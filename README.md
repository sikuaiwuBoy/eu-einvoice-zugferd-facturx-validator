# EU E-Invoice Validator & Extractor (ZUGFeRD 2.6 / Factur-X 1.10 / XRechnung / Peppol BIS 3.0)

Validate and extract clean, ERP-ready **JSON + CSV line items** from European B2B e-invoices — supporting **ZUGFeRD 2.6**, **Factur-X 1.10**, **XRechnung 3.x**, **Peppol BIS Billing 3.0**, and **hybrid PDF/A-3 files** (including zlib `FlateDecode`-compressed embedded XML streams).

Built for the **2027 Germany & France B2B e-invoicing mandates**, **accountants**, **n8n / Make / Zapier workflows**, and **AI agents via Apify MCP Server**.

> **Prefer a zero-upload, GDPR-safe web UI?** Try the 100% browser-local validator at **[packcrop.com/einvoice](https://packcrop.com/einvoice/)** — invoices never leave your device. Technical guide: [ZUGFeRD / Factur-X / XRechnung validation guide](https://packcrop.com/guides/zugferd-facturx-xrechnung-validation-guide/).

---

## Key Features

- **Multi-Attachment PDF/A-3 Extraction (Separate from Conformance)**: Scans every stream inside PDF/A-3 files (uncompressed or zlib `FlateDecode`) using strict leading XML root-element matching — safely skipping compressed non-invoice XML attachments (even those with nested `<Invoice>` tags) and logging them in `extraction.nonInvoiceXmlRoots`.
- **20+ EN 16931 & XRechnung Business Rules**:
  - Validates mandatory business terms (`BT-1` invoice #, `BT-2` ISO date, `BT-3` UNTDID 1001 type code, `BT-5` ISO-4217 currency, `BT-27/40/31/32` seller details & VAT/tax ID, `BT-44/55` buyer details).
  - Supports **Strict German XRechnung Mode** (`BR-DE-15`: enforces `BT-10` Buyer Reference / Leitweg-ID).
  - Verifies **arithmetic & tax cross-checks** (`net + tax == gross`, `gross - prepaid == duePayable`, `BR-CO-14` `sum(taxBreakdown.taxAmount) == taxTotal`, `BR-S-09` `basisAmount * rate == taxAmount`, `sum(lineItems) == lineTotal`, and line-level `qty * unitPrice`).
- **Normalized JSON + Flat CSV Output**: Extracts `seller`, `buyer`, `totals`, `taxBreakdown`, `lineItems`, and `csvLineItems` regardless of whether input is **UN/CEFACT CII** or **OASIS UBL 2.1**.
- **Pure Node.js (256 MB RAM)**: Zero headless browser or Java runtime startup overhead.

---

## Browser-Local Batch UI & Custom ERP Integration

- **Free Browser-Local Validator (Zero Upload, GDPR-Safe):** Validate ZUGFeRD 2.6, Factur-X 1.10 & XRechnung 3.0 PDF/A-3 files directly in your browser at **[packcrop.com/einvoice](https://packcrop.com/einvoice/)** (optional `$15` lifetime Batch Pro license for unlimited batch CSV/JSON exports).
- **Need Custom ERP / DATEV / Odoo / SAP E-Invoice Automation?** Hire our engineering team via Fiverr escrow (starting at `$25`, 24–72h turnaround): **[Fiverr — EU ZUGFeRD / Factur-X / XRechnung Automation](https://www.fiverr.com/s/wbDXyBB)**.

---

## Example Input

```json
{
  "invoices": [
    {
      "source": "supplier-invoice.pdf",
      "url": "https://example.eu/invoices/2027-001.pdf"
    }
  ],
  "strictXRechnung": true,
  "includeLineItems": true
}
```

You can also pass raw XML strings (`{ "xml": "<?xml ...", "source": "inv.xml" }`) or Base64 PDF/A-3 payloads (`{ "pdfBase64": "...", "source": "inv.pdf" }`).

## Example Output Fields

- `extractionStatus` (`EXTRACTED` | `EXTRACTED_MULTIPLE_CANDIDATES` | `DIRECT_XML` | `NO_INVOICE_XML` | `FAILED`) — decoupled from validation so extraction success is never mistaken for EN 16931 conformance.
- `conformanceStatus` (`PASS` | `FAIL` | `NOT_EVALUATED`) and `extraction` metadata (`inputType`, `streamsScanned`, `xmlStreamsFound`, `invoiceCandidatesFound`, `nonInvoiceXmlRoots`, `encoding`, `selectedRootElement`).
- `isValid` (`boolean`), `format` (`ZUGFeRD / Factur-X` | `XRechnung` | `Peppol BIS 3.0`), `profile` (`EN 16931 (Comfort)` | `XRechnung 3.0` | `EXTENDED`), `syntax` (`CII` | `UBL`)
- `invoiceNumber`, `issueDate`, `currency`, `buyerReference`, `sellerName`, `buyerName`, `grossTotal`
- `totals`, `taxBreakdown[]`, `lineItems[]`, `csvLineItems`
- `errorCount`, `warningCount`, `errors[]`, `warnings[]`

*Disclaimer: Automated EN 16931 / XRechnung checks accelerate validation and extraction at scale but do not replace official KoSIT certification or tax advisor sign-off.*
