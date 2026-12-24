# Synthetic document fixtures (W346)

Four generated pictures used by the document-intelligence tests. Everything on them is invented (names, numbers, dates, the "authority"); no real person, organisation or document is involved, and they carry the words "synthetic sample". They are not real licences and prove nothing about any applicant.

| File | What it is |
|---|---|
| `en-licence-clean.jpg` | English professional licence page, clean |
| `ar-licence-clean.jpg` | Arabic professional licence page (right to left, Western digits), clean |
| `fr-commercial-degraded.jpg` | French commercial registration page, rotated, noisy, downscaled, JPEG quality 35 |
| `es-national-id.pdf` | Spanish national identity page as a one-page PDF (exercises the PDF path) |
| `en-licence-blurry.jpg` | English licence page blurred beyond reading (must be sent back for replacement) |

`gen-synthetic-corpus.py` is the seeded generator (Pillow, OpenCV, arabic-reshaper, python-bidi; macOS system fonts). It is documentation of how the pictures were made; tests do not run it.
