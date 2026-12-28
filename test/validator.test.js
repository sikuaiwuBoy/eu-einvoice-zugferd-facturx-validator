import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
    extractInvoiceXmlFromPdf,
    extractXmlFromPdfBuffer,
    validateInvoiceXml,
    processInvoiceEntry,
} from '../src/validator.js';

function buildSyntheticPdf(streams) {
    const parts = [Buffer.from('%PDF-1.7\n', 'latin1')];
    streams.forEach((s, idx) => {
        const header = s.filter
            ? `${idx + 1} 0 obj\n<< /Filter /${s.filter} >>\nstream\n`
            : `${idx + 1} 0 obj\n<< /Length ${s.data.length} >>\nstream\n`;
        parts.push(Buffer.from(header, 'latin1'));
        parts.push(s.data);
        parts.push(Buffer.from('\nendstream\nendobj\n', 'latin1'));
    });
    parts.push(Buffer.from('%%EOF\n', 'latin1'));
    return Buffer.concat(parts);
}

const VALID_CII_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocumentContext>
    <ram:GuidelineSpecifiedDocumentContextParameter>
      <ram:ID>urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:en16931</ram:ID>
    </ram:GuidelineSpecifiedDocumentContextParameter>
  </rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>
    <ram:ID>00421-2027</ram:ID>
    <ram:TypeCode>380</ram:TypeCode>
    <ram:IssueDateTime><udt:DateTimeString format="102">20270104</udt:DateTimeString></ram:IssueDateTime>
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
    <ram:IncludedSupplyChainTradeLineItem>
      <ram:AssociatedDocumentLineDocument><ram:LineID>1</ram:LineID></ram:AssociatedDocumentLineDocument>
      <ram:SpecifiedTradeProduct><ram:Name>API Compliance Audit</ram:Name></ram:SpecifiedTradeProduct>
      <ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>250.00</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>
      <ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="EA">2</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
      <ram:SpecifiedLineTradeSettlement>
        <ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>19.00</ram:RateApplicablePercent></ram:ApplicableTradeTax>
        <ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>500.00</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation>
      </ram:SpecifiedLineTradeSettlement>
    </ram:IncludedSupplyChainTradeLineItem>
    <ram:ApplicableHeaderTradeAgreement>
      <ram:BuyerReference>PO-9876</ram:BuyerReference>
      <ram:SellerTradeParty>
        <ram:Name>Muster GmbH</ram:Name>
        <ram:PostalTradeAddress><ram:CountryID>DE</ram:CountryID></ram:PostalTradeAddress>
        <ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">DE123456789</ram:ID></ram:SpecifiedTaxRegistration>
      </ram:SellerTradeParty>
      <ram:BuyerTradeParty>
        <ram:Name>Client SAS</ram:Name>
        <ram:PostalTradeAddress><ram:CountryID>FR</ram:CountryID></ram:PostalTradeAddress>
      </ram:BuyerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeSettlement>
      <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
      <ram:ApplicableTradeTax>
        <ram:CalculatedAmount>95.00</ram:CalculatedAmount>
        <ram:TypeCode>VAT</ram:TypeCode>
        <ram:BasisAmount>500.00</ram:BasisAmount>
        <ram:CategoryCode>S</ram:CategoryCode>
        <ram:RateApplicablePercent>19.00</ram:RateApplicablePercent>
      </ram:ApplicableTradeTax>
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>500.00</ram:LineTotalAmount>
        <ram:TaxBasisTotalAmount>500.00</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount currencyID="EUR">95.00</ram:TaxTotalAmount>
        <ram:GrandTotalAmount>595.00</ram:GrandTotalAmount>
        <ram:TotalPrepaidAmount>100.00</ram:TotalPrepaidAmount>
        <ram:DuePayableAmount>495.00</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;

const VALID_UBL_XRECHNUNG = `<?xml version="1.0" encoding="UTF-8"?>
<ubl:Invoice xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
  xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
  xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</cbc:CustomizationID>
  <cbc:ID>XR-2027-09</cbc:ID>
  <cbc:IssueDate>2027-01-04</cbc:IssueDate>
  <cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
  <cbc:BuyerReference>04011000-12345-67</cbc:BuyerReference>
  <cac:AccountingSupplierParty><cac:Party>
    <cac:PostalAddress><cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country></cac:PostalAddress>
    <cac:PartyTaxScheme><cbc:CompanyID>DE999888777</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>
    <cac:PartyLegalEntity><cbc:RegistrationName>Nordic Tech GmbH</cbc:RegistrationName></cac:PartyLegalEntity>
  </cac:Party></cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty><cac:Party>
    <cac:PostalAddress><cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country></cac:PostalAddress>
    <cac:PartyLegalEntity><cbc:RegistrationName>Behoerde Berlin</cbc:RegistrationName></cac:PartyLegalEntity>
  </cac:Party></cac:AccountingCustomerParty>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="EUR">38.00</cbc:TaxAmount>
    <cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">200.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">38.00</cbc:TaxAmount>
      <cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory>
    </cac:TaxSubtotal>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="EUR">200.00</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="EUR">200.00</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="EUR">238.00</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="EUR">238.00</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
  <cac:InvoiceLine>
    <cbc:ID>1</cbc:ID>
    <cbc:InvoicedQuantity unitCode="HUR">2</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="EUR">200.00</cbc:LineExtensionAmount>
    <cac:Item><cbc:Name>Support</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item>
    <cac:Price><cbc:PriceAmount currencyID="EUR">100.00</cbc:PriceAmount></cac:Price>
  </cac:InvoiceLine>
</ubl:Invoice>`;

test('validates CII ZUGFeRD / Factur-X EN 16931 XML and preserves leading zeros', () => {
    const res = validateInvoiceXml(VALID_CII_XML, { source: 'factur-x.xml' });
    assert.equal(res.isValid, true);
    assert.equal(res.syntax, 'CII');
    assert.equal(res.format, 'ZUGFeRD / Factur-X');
    assert.equal(res.invoiceNumber, '00421-2027');
    assert.equal(res.issueDate, '2027-01-04');
    assert.equal(res.totals.grossTotal, 595);
    assert.equal(res.totals.duePayable, 495);
    assert.equal(res.lineItems.length, 1);
    assert.match(res.csvLineItems, /API Compliance Audit/);
});

test('validates UBL 2.1 XRechnung 3.0 XML with Leitweg-ID', () => {
    const res = validateInvoiceXml(VALID_UBL_XRECHNUNG, { strictXRechnung: true, source: 'xr.xml' });
    assert.equal(res.isValid, true);
    assert.equal(res.syntax, 'UBL');
    assert.equal(res.format, 'XRechnung');
    assert.equal(res.profile, 'XRechnung 3.0');
    assert.equal(res.buyerReference, '04011000-12345-67');
    assert.equal(res.seller.vatId, 'DE999888777');
    assert.equal(res.grossTotal, 238);
});

test('extracts zlib FlateDecode-compressed XML from synthetic PDF/A-3 buffer', async () => {
    const compressed = zlib.deflateSync(Buffer.from(VALID_CII_XML, 'utf8'));
    const pdfBuf = Buffer.concat([
        Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /EmbeddedFile /Filter /FlateDecode >>\nstream\n', 'latin1'),
        compressed,
        Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
    const extracted = extractXmlFromPdfBuffer(pdfBuf);
    assert.ok(extracted && extracted.includes('00421-2027'));

    const res = await processInvoiceEntry({ pdfBase64: pdfBuf.toString('base64'), source: 'hybrid.pdf' });
    assert.equal(res.isValid, true);
    assert.equal(res.invoiceNumber, '00421-2027');
});

test('catches missing Seller VAT, invalid currency, missing BT-10 (strict), and arithmetic mismatch', () => {
    const badXml = VALID_CII_XML
        .replace('<ram:ID schemeID="VA">DE123456789</ram:ID>', '')
        .replace('<ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>', '<ram:InvoiceCurrencyCode>ZZZ</ram:InvoiceCurrencyCode>')
        .replace('<ram:BuyerReference>PO-9876</ram:BuyerReference>', '')
        .replace('<ram:GrandTotalAmount>595.00</ram:GrandTotalAmount>', '<ram:GrandTotalAmount>610.00</ram:GrandTotalAmount>');

    const res = validateInvoiceXml(badXml, { strictXRechnung: true, source: 'bad.xml' });
    assert.equal(res.isValid, false);
    const rules = new Set(res.errors.map((e) => e.ruleId));
    assert.ok(rules.has('BR-CO-09'), 'Expected missing Seller VAT error');
    assert.ok(rules.has('BR-05-ISO'), 'Expected invalid currency error');
    assert.ok(rules.has('BR-DE-15'), 'Expected missing BT-10 error in strict mode');
    assert.ok(rules.has('BR-CO-15'), 'Expected arithmetic mismatch error');
});

test('PDF with multiple attachments skips non-XML and non-invoice XML streams', async () => {
    const nonXmlStream = zlib.deflateSync(Buffer.from('BT /F1 12 Tf (Hello PDF page) Tj ET', 'utf8'));
    const orderMetadataXml = zlib.deflateSync(
        Buffer.from('<?xml version="1.0" encoding="UTF-8"?><OrderMetadata><Invoice>REF-999</Invoice></OrderMetadata>', 'utf8')
    );
    const xmpStream = Buffer.from(
        '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF/></x:xmpmeta>',
        'utf8'
    );
    const invoiceStream = zlib.deflateSync(Buffer.from(VALID_CII_XML, 'utf8'));

    const pdfBuf = buildSyntheticPdf([
        { filter: 'FlateDecode', data: nonXmlStream },
        { filter: 'FlateDecode', data: orderMetadataXml },
        { data: xmpStream },
        { filter: 'FlateDecode', data: invoiceStream },
    ]);

    const res = await processInvoiceEntry({ pdfBase64: pdfBuf.toString('base64'), source: 'multi.pdf' });
    assert.equal(res.extractionStatus, 'EXTRACTED');
    assert.equal(res.conformanceStatus, 'PASS');
    assert.equal(res.isValid, true);
    assert.equal(res.error, null);
    assert.equal(res.invoiceNumber, '00421-2027');
    assert.equal(res.extraction.streamsScanned, 4);
    assert.equal(res.extraction.xmlStreamsFound, 3);
    assert.equal(res.extraction.invoiceCandidatesFound, 1);
    assert.deepEqual(res.extraction.nonInvoiceXmlRoots, ['OrderMetadata', 'xmpmeta']);
});

test('PDF with compressed non-invoice XML stream only is not falsely extracted', async () => {
    const archiveXml = zlib.deflateSync(
        Buffer.from('<?xml version="1.0" encoding="UTF-8"?><OrderArchive><Invoice>REF-1</Invoice></OrderArchive>', 'utf8')
    );
    const pdfBuf = buildSyntheticPdf([
        { filter: 'FlateDecode', data: archiveXml },
    ]);

    assert.equal(extractXmlFromPdfBuffer(pdfBuf), null);
    const ext = extractInvoiceXmlFromPdf(pdfBuf);
    assert.equal(ext.status, 'NO_INVOICE_XML');
    assert.deepEqual(ext.nonInvoiceXmlRoots, ['OrderArchive']);

    const res = await processInvoiceEntry({ pdfBase64: pdfBuf.toString('base64'), source: 'archive.pdf' });
    assert.equal(res.extractionStatus, 'NO_INVOICE_XML');
    assert.equal(res.conformanceStatus, 'NOT_EVALUATED');
    assert.equal(res.isValid, false);
    assert.ok(res.error && res.error.includes('OrderArchive'));
    assert.deepEqual(res.extraction.nonInvoiceXmlRoots, ['OrderArchive']);
});

test('PDF with validly extracted invoice that fails totals & tax business rules separates extraction from conformance', async () => {
    const badTotalsXml = VALID_CII_XML
        .replace('<ram:GrandTotalAmount>595.00</ram:GrandTotalAmount>', '<ram:GrandTotalAmount>610.00</ram:GrandTotalAmount>')
        .replace('<ram:CalculatedAmount>95.00</ram:CalculatedAmount>', '<ram:CalculatedAmount>90.00</ram:CalculatedAmount>');
    const pdfBuf = buildSyntheticPdf([
        { filter: 'FlateDecode', data: zlib.deflateSync(Buffer.from(badTotalsXml, 'utf8')) },
    ]);

    const res = await processInvoiceEntry({ pdfBase64: pdfBuf.toString('base64'), source: 'bad-totals.pdf' });
    assert.equal(res.extractionStatus, 'EXTRACTED');
    assert.equal(res.error, null);
    assert.equal(res.conformanceStatus, 'FAIL');
    assert.equal(res.isValid, false);
    const rules = new Set(res.errors.map((e) => e.ruleId));
    assert.ok(rules.has('BR-CO-15'), 'Expected BR-CO-15 gross total mismatch');
    assert.ok(rules.has('BR-CO-14'), 'Expected BR-CO-14 tax total mismatch');
    assert.ok(rules.has('BR-S-09'), 'Expected BR-S-09 tax calculation mismatch');
});

test('PDF with multiple embedded invoice XML attachments prefers guideline-bearing invoice and warns', async () => {
    const minimalUblNoGuideline = VALID_UBL_XRECHNUNG.replace(
        /<cbc:CustomizationID>[\s\S]*?<\/cbc:CustomizationID>/,
        ''
    );
    const pdfBuf = buildSyntheticPdf([
        { filter: 'FlateDecode', data: zlib.deflateSync(Buffer.from(minimalUblNoGuideline, 'utf8')) },
        { filter: 'FlateDecode', data: zlib.deflateSync(Buffer.from(VALID_CII_XML, 'utf8')) },
    ]);

    const res = await processInvoiceEntry({ pdfBase64: pdfBuf.toString('base64'), source: 'two-invoices.pdf' });
    assert.equal(res.extractionStatus, 'EXTRACTED_MULTIPLE_CANDIDATES');
    assert.equal(res.extraction.invoiceCandidatesFound, 2);
    assert.equal(res.invoiceNumber, '00421-2027');
    assert.equal(res.conformanceStatus, 'PASS');
    assert.ok(res.warnings.some((w) => w.ruleId === 'EXT-MULTI-INVOICE'));
});
