#!/usr/bin/env node

import { chmod, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import {
  LegaliSignApiError,
  LegaliSignClient,
  type AnchorInput,
  type EmailLocale,
  type EnvelopeStatus,
  type FieldInput,
} from "@legalisign/sdk";

const USAGE = `LegaliSign CLI

Usage:
  legalisign login
  legalisign logout | whoami
  legalisign send <file.pdf> --signer "Name <email>" [--signer ...] [options]
  legalisign list [--status draft|sent|completed|cancelled]
  legalisign show <envelopeId>
  legalisign resend <envelopeId> <email>
  legalisign fix-email <envelopeId> <current> <new>
  legalisign self-sign <envelopeId> [--style dancing]
  legalisign cancel <envelopeId>
  legalisign delete <envelopeId> [--yes]
  legalisign download <envelopeId> [--type combined|final|certificate] [--out .]
  legalisign --version | --help

Options of send:
  --field "signer=1,page=1,x=.7,y=.8,w=.2,h=.08"  place a zone, in fractions of the page
  --anchor "signer=1,text=Signature,dx=0,dy=.02"  place a zone on a text of the PDF
  --auto                                          place the signatures automatically
                                                  (default without --field or --anchor)
  --title, --subject, --message <text>            title, email subject, email message
  --expires-in <days>                             how long the signing links last
  --lang fr|en|es|de|it|pt|nl|pl|ro|tr|ja|ko|id|ar|he
                                                  language of the emails to the signers`;

// The API words its errors in French: the known codes get an English text.
const ERRORS: Record<string, string> = {
  unauthorized: "The API key is missing, invalid or revoked.",
  forbidden: "The API key lacks the scope this command needs.",
  not_found: "Not found.",
  already_sent: "The document has already been sent.",
  already_completed: "The document is already completed.",
  rate_limited: "Rate limit reached, try again later.",
  quota_exceeded: "The storage quota is exceeded.",
  plan_limit_reached: "The monthly documents of your plan are used up.",
};

type Config = { apiKey: string };

function configPath(): string {
  const root =
    process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(root, "legalisign", "config.json");
}

async function readConfig(): Promise<Config | null> {
  try {
    return JSON.parse(await readFile(configPath(), "utf8")) as Config;
  } catch {
    return null;
  }
}

async function configuredKey(): Promise<string> {
  const key = process.env.LEGALISIGN_API_KEY ?? (await readConfig())?.apiKey;
  if (!key) {
    throw new Error("Sign in first with `legalisign login`, or set LEGALISIGN_API_KEY.");
  }
  return key;
}

async function client(): Promise<LegaliSignClient> {
  return new LegaliSignClient({
    apiKey: await configuredKey(),
    baseUrl: process.env.LEGALISIGN_BASE_URL,
  });
}

function required(value: string | undefined, label: string): string {
  if (!value) throw new Error(`${label} required.\n\n${USAGE}`);
  return value;
}

function parseSigner(value: string): { name: string; email: string } {
  const match = /^(.*?)\s*<([^<>]+)>$/.exec(value.trim());
  if (!match?.[1] || !match[2].includes("@")) {
    throw new Error(`Invalid signer: ${value}`);
  }
  return { name: match[1].trim(), email: match[2].trim().toLowerCase() };
}

function keyValues(value: string): Record<string, string> {
  return Object.fromEntries(
    value.split(",").map((part) => {
      const [key, ...rest] = part.split("=");
      return [key.trim(), rest.join("=").trim()];
    }),
  );
}

function parseField(value: string, documentId: string): FieldInput {
  const item = keyValues(value);
  return {
    signerIndex: Number(item.signer) - 1,
    documentId,
    type: item.type ?? "signature",
    page: Number(item.page),
    x: Number(item.x),
    y: Number(item.y),
    width: Number(item.w),
    height: Number(item.h),
  };
}

function parseAnchor(value: string, documentId: string): AnchorInput {
  const item = keyValues(value);
  return {
    signerIndex: Number(item.signer) - 1,
    documentId,
    text: required(item.text, "Anchor text"),
    type: item.type ?? "signature",
    dx: item.dx ? Number(item.dx) : undefined,
    dy: item.dy ? Number(item.dy) : undefined,
  };
}

async function readSecret(): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY || typeof input.setRawMode !== "function") {
    throw new Error("Entering the API key requires an interactive terminal.");
  }

  const wasRaw = input.isRaw;
  const wasPaused = input.isPaused();
  emitKeypressEvents(input);
  input.setRawMode(true);
  input.resume();
  process.stderr.write("API key (lsk_...): ");

  try {
    return await new Promise<string>((resolveSecret, rejectSecret) => {
      let value = "";
      const cleanup = () => {
        input.off("keypress", onKeypress);
        input.off("end", onEnd);
        input.off("error", onError);
      };
      const onEnd = () => {
        cleanup();
        rejectSecret(new Error("Unexpected end of input."));
      };
      const onError = (error: Error) => {
        cleanup();
        rejectSecret(error);
      };
      const onKeypress = (
        character: string | undefined,
        key: { name?: string; ctrl?: boolean; meta?: boolean },
      ) => {
        if (key.ctrl && key.name === "c") {
          cleanup();
          rejectSecret(new Error("Cancelled."));
        } else if (key.name === "return" || key.name === "enter") {
          cleanup();
          resolveSecret(value);
        } else if (key.name === "backspace") {
          value = value.slice(0, -1);
        } else if (
          character &&
          !key.ctrl &&
          !key.meta &&
          value.length < 512
        ) {
          value += character;
        }
      };
      input.on("keypress", onKeypress);
      input.once("end", onEnd);
      input.once("error", onError);
    });
  } finally {
    process.stderr.write("\n");
    input.setRawMode(Boolean(wasRaw));
    if (wasPaused) input.pause();
  }
}

async function login(args: string[]): Promise<void> {
  if (args.length > 0) {
    throw new Error("Never pass an API key on the command line.");
  }

  const key = await readSecret();
  if (!key.startsWith("lsk_")) throw new Error("Invalid API key.");

  const path = configPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify({ apiKey: key }, null, 2)}\n`, {
    mode: 0o600,
  });
  await chmod(path, 0o600);
  console.log("✅ API key saved.");
}

async function logout(): Promise<void> {
  await unlink(configPath()).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  console.log("✅ Signed out.");
}

async function whoami(): Promise<void> {
  const me = await (await client()).me();
  console.log(`✅ ${me.name} <${me.email}>`);
  console.log(me.scopes.join(", "));
}

async function send(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      signer: { type: "string", multiple: true },
      auto: { type: "boolean" },
      field: { type: "string", multiple: true },
      anchor: { type: "string", multiple: true },
      title: { type: "string" },
      "expires-in": { type: "string" },
      subject: { type: "string" },
      message: { type: "string" },
      lang: { type: "string" },
    },
  });
  const path = resolve(required(parsed.positionals[0], "PDF file"));
  const signerValues = parsed.values.signer ?? [];
  if (signerValues.length === 0) throw new Error("Add at least one --signer.");
  const signers = signerValues.map(parseSigner);
  const api = await client();
  const bytes = await readFile(path);
  const created = await api.createEnvelope(
    new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
    basename(path),
  );

  const fields = parsed.values.field?.map((value) =>
    parseField(value, created.documentId),
  );
  const anchors = parsed.values.anchor?.map((value) =>
    parseAnchor(value, created.documentId),
  );
  await api.configureEnvelope(created.envelopeId, {
    signers,
    auto: !fields?.length && !anchors?.length ? true : parsed.values.auto,
    fields,
    anchors,
    title: parsed.values.title,
    expiresInDays: parsed.values["expires-in"]
      ? Number(parsed.values["expires-in"])
      : undefined,
    emailSubject: parsed.values.subject,
    invitationMessage: parsed.values.message,
    emailLocale: parsed.values.lang as EmailLocale | undefined,
  });
  await api.sendEnvelope(created.envelopeId);
  console.log(`✅ Document sent: ${created.envelopeId}`);
}

async function list(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    options: { status: { type: "string" } },
  });
  const response = await (await client()).listEnvelopes({
    status: parsed.values.status as EnvelopeStatus | undefined,
  });
  if (response.data.length === 0) {
    console.log("No documents.");
    return;
  }
  for (const envelope of response.data) {
    console.log(
      `${envelope.id}\t${envelope.status}\t${envelope.progress.signed}/${envelope.progress.total}\t${envelope.title}`,
    );
  }
}

async function show(args: string[]): Promise<void> {
  const envelope = await (await client()).getEnvelope(
    required(args[0], "Envelope ID"),
  );
  console.log(`${envelope.title}, ${envelope.status}`);
  for (const signer of envelope.signers) {
    console.log(
      `${signer.status === "signed" ? "✅" : "○"} ${signer.name} <${signer.email}>${signer.signedAt ? `, ${signer.signedAt}` : ""}`,
    );
  }
}

async function signerCommand(
  args: string[],
  mode: "resend" | "fix-email",
): Promise<void> {
  const envelopeId = required(args[0], "Envelope ID");
  const oldEmail = required(args[1], "Current address");
  const api = await client();
  const envelope = await api.getEnvelope(envelopeId);
  const signer = envelope.signers.find(
    (item) => item.email.toLowerCase() === oldEmail.toLowerCase(),
  );
  if (!signer) throw new Error("Signer not found.");

  if (mode === "resend") {
    await api.resendInvitation(envelopeId, signer.id);
    console.log("✅ Invitation sent again.");
  } else {
    await api.correctSignerEmail(
      envelopeId,
      signer.id,
      required(args[2], "New address"),
    );
    console.log("✅ Address corrected and invitation sent again.");
  }
}

async function selfSign(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: { style: { type: "string" } },
  });
  const id = required(parsed.positionals[0], "Envelope ID");
  const { status } = await (await client()).selfSign(id, {
    style: parsed.values.style ?? "dancing",
  });
  console.log(
    status === "completed"
      ? "✅ Document signed and completed."
      : `✅ Document signed. The final files are not ready yet: legalisign show ${id}`,
  );
}

async function cancel(args: string[]): Promise<void> {
  await (await client()).cancelEnvelope(required(args[0], "Envelope ID"));
  console.log("✅ Document cancelled.");
}

// Permanent deletion: asks for confirmation unless --yes is given, and
// refuses to run unattended without it.
async function remove(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: { yes: { type: "boolean", short: "y" } },
  });
  const id = required(parsed.positionals[0], "Envelope ID");
  if (!parsed.values.yes) {
    if (!process.stdin.isTTY) {
      throw new Error("Add --yes to delete without confirmation.");
    }
    const prompt = createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    const answer = await prompt
      .question(`Permanently delete document ${id}? (y/N) `)
      .finally(() => prompt.close());
    if (!/^y(es)?$/i.test(answer.trim())) {
      console.log("Nothing was deleted.");
      return;
    }
  }
  await (await client()).deleteEnvelope(id);
  console.log("✅ Document permanently deleted.");
}

async function download(args: string[]): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      type: { type: "string" },
      out: { type: "string" },
    },
  });
  const id = required(parsed.positionals[0], "Envelope ID");
  const api = await client();
  const envelope = await api.getEnvelope(id);
  const document = envelope.documents[0];
  if (!document) throw new Error("This envelope has no file.");

  const result = await api.download(
    id,
    document.id,
    (parsed.values.type ?? "combined") as
      | "combined"
      | "final"
      | "certificate",
  );
  // basename: the filename comes from the server (user-renamable display
  // name, percent-decoded), it must never escape the --out directory.
  const target = resolve(parsed.values.out ?? ".", basename(result.filename));
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, new Uint8Array(await result.blob.arrayBuffer()));
  console.log(`✅ Downloaded: ${target}`);
}

async function version(): Promise<string> {
  const manifest = await readFile(new URL("../package.json", import.meta.url), "utf8");
  return (JSON.parse(manifest) as { version: string }).version;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "login":
      return login(args);
    case "logout":
      return logout();
    case "whoami":
      return whoami();
    case "send":
      return send(args);
    case "list":
      return list(args);
    case "show":
      return show(args);
    case "resend":
      return signerCommand(args, "resend");
    case "fix-email":
      return signerCommand(args, "fix-email");
    case "self-sign":
      return selfSign(args);
    case "cancel":
      return cancel(args);
    case "delete":
      return remove(args);
    case "download":
      return download(args);
    case "--version":
    case "-v":
      console.log(await version());
      return;
    case "help":
    case "--help":
    case "-h":
    case undefined:
      console.log(USAGE);
      return;
    default:
      throw new Error(`Unknown command: ${command}\n\n${USAGE}`);
  }
}

main().catch((error: unknown) => {
  if (error instanceof LegaliSignApiError) {
    console.error(
      `❌ ${ERRORS[error.code] ?? error.message} (${error.code}, HTTP ${error.status})`,
    );
  } else {
    console.error(
      `❌ ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  process.exitCode = 1;
});
