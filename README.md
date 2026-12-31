# @legalisign/cli

Official command line of [LegaliSign](https://www.legalisign.com): send PDFs for electronic signature, follow who has signed, and download the signed files with their proof certificate. Documents are hosted in the European Union.

Node.js 18 or later.

## Installation

```bash
npm install -g @legalisign/cli
```

## Sign in

Create a key in [your account](https://app.legalisign.com/account/api-keys), then:

```bash
legalisign login
```

The key is saved in `~/.config/legalisign/config.json`, readable by you only. In a script or in CI, set `LEGALISIGN_API_KEY` instead: it takes precedence over the file.

To try things out, use a test key (`lsk_test_...`): it emails nobody and makes documents with no legal value.

## Send a document

```bash
legalisign send contract.pdf --signer "Ada Lovelace <ada@example.com>"
```

With a live key, this emails the signers right away. Repeat `--signer` for each person. Signatures are placed automatically, unless you place them yourself:

```bash
# On a text that appears once in the PDF
legalisign send contract.pdf --signer "Ada Lovelace <ada@example.com>" \
  --anchor "signer=1,text=Signature,dy=.02"

# At coordinates, in fractions of the page from its top left corner
legalisign send contract.pdf --signer "Ada Lovelace <ada@example.com>" \
  --field "signer=1,page=1,x=.7,y=.8,w=.2,h=.08"
```

## Commands

| Command | What it does |
| --- | --- |
| `login`, `logout`, `whoami` | Save the key, delete it, show its account and scopes |
| `send <file.pdf>` | Send a PDF for signature |
| `list [--status sent]` | List your documents |
| `show <envelopeId>` | Show who has signed |
| `resend <envelopeId> <email>` | Send an invitation again |
| `fix-email <envelopeId> <current> <new>` | Correct an address and invite the signer again |
| `self-sign <envelopeId>` | Sign a draft yourself |
| `cancel <envelopeId>` | Cancel a document |
| `delete <envelopeId> [--yes]` | Permanently delete a document |
| `download <envelopeId> [--type final] [--out .]` | Download the signed file, the certificate, or both in one PDF |

`legalisign --help` lists every option. A command that fails exits with a non-zero code.

To use LegaliSign from your code, see the [SDK](https://www.npmjs.com/package/@legalisign/sdk) and the [API reference](https://www.legalisign.com/en/api-reference).

## Support

support@legalisign.com

## License

[MIT](LICENSE)
