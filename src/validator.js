import zlib from 'node:zlib';
import { XMLParser } from 'fast-xml-parser';

const VALID_TYPE_CODES = new Set([
    '325', '326', '380', '381', '383', '384', '386', '389', '393', '394', '395', '457', '575', '623', '751',
]);

const VALID_CURRENCIES = new Set([
    'EUR', 'USD', 'GBP', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'BGN', 'HRK',
    'CAD', 'AUD', 'JPY', 'CNY', 'SGD', 'HKD', 'NZD', 'MXN', 'BRL', 'INR', 'TRY', 'ZAR', 'ILS',
]);

const xmlParser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
});

function asArray(v) {
    if (v === undefined || v === null) return [];
    return Array.isArray(v) ? v : [v];
}

function textVal(v) {
    if (v === undefined || v === null) return '';
    if (typeof v === 'object') {
        if (v['#text'] !== undefined) return String(v['#text']).trim();
        return '';
    }
    return String(v).trim();
}

function numVal(v) {
    const t = textVal(v);
    if (!t) return null;
    const n = Number(t.replace(',', '.'));
    return Number.isFinite(n) ? n : null;
}

function round2(n) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function approxEq(a, b, tol = 0.02) {
    if (a === null || b === null) return false;
    return Math.abs(a - b) <= tol;
}

function formatDateNormalized(raw) {
    const s = textVal(raw);
    if (/^\d{8}$/.test(s)) {
        return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    }
    return s;
}

function isValidIsoDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function detectXmlRoot(candidate) {
    if (!candidate || typeof candidate !== 'string') return false;
    return (
        /<(?:[a-zA-Z0-9_-]+:)?CrossIndustryInvoice\b/.test(candidate) ||
        /<(?:[a-zA-Z0-9_-]+:)?Invoice\b/.test(candidate) ||
        /<(?:[a-zA-Z0-9_-]+:)?CreditNote\b/.test(candidate)
    );
}

function trimXmlEnvelope(text) {
    const startDecl = text.indexOf('<?xml');
    const ciiStart = text.search(/<(?:[a-zA-Z0-9_-]+:)?CrossIndustryInvoice\b/);
    const invStart = text.search(/<(?:[a-zA-Z0-9_-]+:)?Invoice\b/);
    const cnStart = text.search(/<(?:[a-zA-Z0-9_-]+:)?CreditNote\b/);
    const starts = [startDecl, ciiStart, invStart, cnStart].filter((i) => i >= 0);
    if (!starts.length) return null;
    const start = Math.min(...starts);
    let slice = text.slice(start);
    const endMatch = slice.match(/<\/(?:[a-zA-Z0-9_-]+:)?(?:CrossIndustryInvoice|Invoice|CreditNote)\s*>/);
    if (endMatch && endMatch.index !== undefined) {
        slice = slice.slice(0, endMatch.index + endMatch[0].length);
    }
    return slice.trim();
}

export function extractXmlFromPdfBuffer(buffer) {
    if (!Buffer.isBuffer(buffer)) return null;
    const raw = buffer.toString('latin1');

    // 1. Check FlateDecode / generic PDF stream blocks
    let searchIdx = 0;
    while (searchIdx < raw.length) {
        const sIdx = raw.indexOf('stream', searchIdx);
        if (sIdx === -1) break;
        const prevChar = sIdx > 0 ? raw[sIdx - 1] : '\n';
        if (prevChar !== '\n' && prevChar !== '\r' && prevChar !== '>' && prevChar !== ' ') {
            searchIdx = sIdx + 6;
            continue;
        }
        let dataStart = sIdx + 6;
        if (raw[dataStart] === '\r' && raw[dataStart + 1] === '\n') dataStart += 2;
        else if (raw[dataStart] === '\n' || raw[dataStart] === '\r') dataStart += 1;

        const eIdx = raw.indexOf('endstream', dataStart);
        if (eIdx === -1) break;

        let dataEnd = eIdx;
        while (dataEnd > dataStart && (raw[dataEnd - 1] === '\n' || raw[dataEnd - 1] === '\r')) {
            dataEnd -= 1;
        }

        const chunk = buffer.subarray(dataStart, dataEnd);
        // Try raw text first
        const chunkText = chunk.toString('utf8');
        if (detectXmlRoot(chunkText)) {
            const cleaned = trimXmlEnvelope(chunkText);
            if (cleaned) return cleaned;
        }
        // Try zlib inflate (FlateDecode)
        if (chunk.length > 4) {
            try {
                const inflated = zlib.inflateSync(chunk).toString('utf8');
                if (detectXmlRoot(inflated)) {
                    const cleaned = trimXmlEnvelope(inflated);
                    if (cleaned) return cleaned;
                }
            } catch {
                // Not a zlib stream, try raw inflate fallback
                try {
                    const inflatedRaw = zlib.inflateRawSync(chunk).toString('utf8');
                    if (detectXmlRoot(inflatedRaw)) {
                        const cleaned = trimXmlEnvelope(inflatedRaw);
                        if (cleaned) return cleaned;
                    }
                } catch {
                    // Ignore non-deflate streams (images, fonts, etc.)
                }
            }
        }
        searchIdx = eIdx + 9;
    }

    // 2. Fallback: raw uncompressed XML anywhere in file
    const utf8 = buffer.toString('utf8');
    if (detectXmlRoot(utf8)) {
        return trimXmlEnvelope(utf8);
    }
    return null;
}

function classifyProfile(guidelineId, syntax) {
    const id = guidelineId || '';
    const lower = id.toLowerCase();
    let format = syntax === 'CII' ? 'ZUGFeRD / Factur-X' : 'UBL 2.1 E-Invoice';
    let profile = id || 'Unknown';

    if (lower.includes('xrechnung')) {
        format = 'XRechnung';
        const ver = id.match(/xrechnung[_-]?([\d.]+)/i);
        profile = ver ? `XRechnung ${ver[1]}` : 'XRechnung';
    } else if (lower.includes('peppol')) {
        format = 'Peppol BIS 3.0';
        profile = 'Peppol BIS Billing 3.0';
    } else if (lower.includes('factur-x') || lower.includes('zugferd')) {
        format = 'ZUGFeRD / Factur-X';
        if (lower.includes('extended')) profile = 'EXTENDED';
        else if (lower.includes('basicwl')) profile = 'BASIC WL';
        else if (lower.includes('basic')) profile = 'BASIC';
        else if (lower.includes('minimum')) profile = 'MINIMUM';
        else profile = 'EN 16931 (Comfort)';
    } else if (lower.includes('en16931')) {
        profile = 'EN 16931 (Comfort)';
    }
    return { format, profile, isXRechnung: lower.includes('xrechnung') };
}

function csvEscape(v) {
    const s = v === null || v === undefined ? '' : String(v);
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
}

function buildCsvLineItems(lineItems) {
    if (!lineItems || !lineItems.length) return '';
    const header = 'lineId,description,quantity,unitCode,unitPrice,lineTotal,vatCategory,vatRate';
    const rows = lineItems.map((it) =>
        [it.lineId, it.description, it.quantity, it.unitCode, it.unitPrice, it.lineTotal, it.vatCategory, it.vatRate]
            .map(csvEscape)
            .join(',')
    );
    return [header, ...rows].join('\n');
}

function extractCii(root) {
    const ctx = root.ExchangedDocumentContext || {};
    const guidelineId = textVal(ctx.GuidelineSpecifiedDocumentContextParameter?.ID);
    const doc = root.ExchangedDocument || {};
    const tx = root.SupplyChainTradeTransaction || {};
    const agr = tx.ApplicableHeaderTradeAgreement || {};
    const set = tx.ApplicableHeaderTradeSettlement || {};
    const sum = set.SpecifiedTradeSettlementHeaderMonetarySummation || {};

    const sellerNode = agr.SellerTradeParty || {};
    const buyerNode = agr.BuyerTradeParty || {};
    const sellerRegs = asArray(sellerNode.SpecifiedTaxRegistration);
    let sellerVatId = '';
    let sellerTaxNumber = '';
    for (const reg of sellerRegs) {
        const idObj = reg?.ID;
        const scheme = idObj?.['@_schemeID'] || '';
        if (scheme === 'VA') sellerVatId = textVal(idObj);
        else if (scheme === 'FC') sellerTaxNumber = textVal(idObj);
        else if (!sellerVatId && /^[A-Z]{2}[A-Z0-9]{2,15}$/.test(textVal(idObj))) sellerVatId = textVal(idObj);
    }

    const buyerRegs = asArray(buyerNode.SpecifiedTaxRegistration);
    let buyerVatId = '';
    for (const reg of buyerRegs) {
        const idObj = reg?.ID;
        if (idObj?.['@_schemeID'] === 'VA') buyerVatId = textVal(idObj);
    }

    const lineItems = asArray(tx.IncludedSupplyChainTradeLineItem).map((li, idx) => {
        const tax = asArray(li.SpecifiedLineTradeSettlement?.ApplicableTradeTax)[0] || {};
        const qtyObj = li.SpecifiedLineTradeDelivery?.BilledQuantity;
        return {
            lineId: textVal(li.AssociatedDocumentLineDocument?.LineID) || String(idx + 1),
            description: textVal(li.SpecifiedTradeProduct?.Name),
            quantity: numVal(qtyObj),
            unitCode: typeof qtyObj === 'object' ? String(qtyObj?.['@_unitCode'] || '') : '',
            unitPrice: numVal(li.SpecifiedLineTradeAgreement?.NetPriceProductTradePrice?.ChargeAmount),
            lineTotal: numVal(li.SpecifiedLineTradeSettlement?.SpecifiedTradeSettlementLineMonetarySummation?.LineTotalAmount),
            vatCategory: textVal(tax.CategoryCode),
            vatRate: numVal(tax.RateApplicablePercent),
        };
    });

    const taxBreakdown = asArray(set.ApplicableTradeTax).map((t) => ({
        typeCode: textVal(t.TypeCode) || 'VAT',
        categoryCode: textVal(t.CategoryCode),
        rate: numVal(t.RateApplicablePercent),
        basisAmount: numVal(t.BasisAmount),
        taxAmount: numVal(t.CalculatedAmount),
    }));

    return {
        syntax: 'CII',
        guidelineId,
        invoiceNumber: textVal(doc.ID),
        issueDate: formatDateNormalized(doc.IssueDateTime?.DateTimeString),
        typeCode: textVal(doc.TypeCode),
        currency: textVal(set.InvoiceCurrencyCode),
        buyerReference: textVal(agr.BuyerReference),
        seller: {
            name: textVal(sellerNode.Name),
            country: textVal(sellerNode.PostalTradeAddress?.CountryID),
            vatId: sellerVatId,
            taxNumber: sellerTaxNumber,
        },
        buyer: {
            name: textVal(buyerNode.Name),
            country: textVal(buyerNode.PostalTradeAddress?.CountryID),
            vatId: buyerVatId,
        },
        totals: {
            lineTotal: numVal(sum.LineTotalAmount),
            taxBasisTotal: numVal(sum.TaxBasisTotalAmount),
            taxTotal: numVal(asArray(sum.TaxTotalAmount)[0]),
            grossTotal: numVal(sum.GrandTotalAmount),
            prepaidAmount: numVal(sum.TotalPrepaidAmount) ?? 0,
            duePayable: numVal(sum.DuePayableAmount),
        },
        taxBreakdown,
        lineItems,
    };
}

function extractUbl(root, rootName) {
    const guidelineId = textVal(root.CustomizationID);
    const sellerParty = root.AccountingSupplierParty?.Party || {};
    const buyerParty = root.AccountingCustomerParty?.Party || {};
    const sellerTaxSchemes = asArray(sellerParty.PartyTaxScheme);
    let sellerVatId = '';
    let sellerTaxNumber = '';
    for (const ts of sellerTaxSchemes) {
        const schemeId = textVal(ts.TaxScheme?.ID).toUpperCase();
        const cid = textVal(ts.CompanyID);
        if (schemeId === 'VAT') sellerVatId = cid;
        else if (cid) sellerTaxNumber = cid;
    }
    const buyerVatId = textVal(asArray(buyerParty.PartyTaxScheme)[0]?.CompanyID);

    const monetary = root.LegalMonetaryTotal || {};
    const rawTaxTotal = asArray(root.TaxTotal)[0] || {};
    const rawLines = asArray(root[rootName === 'CreditNote' ? 'CreditNoteLine' : 'InvoiceLine']);

    const lineItems = rawLines.map((li, idx) => {
        const qtyObj = li[rootName === 'CreditNote' ? 'CreditedQuantity' : 'InvoicedQuantity'];
        const taxCat = asArray(li.Item?.ClassifiedTaxCategory)[0] || {};
        return {
            lineId: textVal(li.ID) || String(idx + 1),
            description: textVal(li.Item?.Name) || textVal(li.Item?.Description),
            quantity: numVal(qtyObj),
            unitCode: typeof qtyObj === 'object' ? String(qtyObj?.['@_unitCode'] || '') : '',
            unitPrice: numVal(li.Price?.PriceAmount),
            lineTotal: numVal(li.LineExtensionAmount),
            vatCategory: textVal(taxCat.ID),
            vatRate: numVal(taxCat.Percent),
        };
    });

    const taxBreakdown = asArray(rawTaxTotal.TaxSubtotal).map((st) => ({
        typeCode: textVal(st.TaxCategory?.TaxScheme?.ID) || 'VAT',
        categoryCode: textVal(st.TaxCategory?.ID),
        rate: numVal(st.TaxCategory?.Percent),
        basisAmount: numVal(st.TaxableAmount),
        taxAmount: numVal(st.TaxAmount),
    }));

    return {
        syntax: 'UBL',
        guidelineId,
        invoiceNumber: textVal(root.ID),
        issueDate: formatDateNormalized(root.IssueDate),
        typeCode: textVal(root.InvoiceTypeCode || root.CreditNoteTypeCode),
        currency: textVal(root.DocumentCurrencyCode),
        buyerReference: textVal(root.BuyerReference),
        seller: {
            name: textVal(sellerParty.PartyLegalEntity?.RegistrationName) || textVal(sellerParty.PartyName?.Name),
            country: textVal(sellerParty.PostalAddress?.Country?.IdentificationCode),
            vatId: sellerVatId,
            taxNumber: sellerTaxNumber,
        },
        buyer: {
            name: textVal(buyerParty.PartyLegalEntity?.RegistrationName) || textVal(buyerParty.PartyName?.Name),
            country: textVal(buyerParty.PostalAddress?.Country?.IdentificationCode),
            vatId: buyerVatId,
        },
        totals: {
            lineTotal: numVal(monetary.LineExtensionAmount),
            taxBasisTotal: numVal(monetary.TaxExclusiveAmount),
            taxTotal: numVal(rawTaxTotal.TaxAmount),
            grossTotal: numVal(monetary.TaxInclusiveAmount),
            prepaidAmount: numVal(monetary.PrepaidAmount) ?? 0,
            duePayable: numVal(monetary.PayableAmount),
        },
        taxBreakdown,
        lineItems,
    };
}

export function validateInvoiceXml(xmlString, options = {}) {
    const { strictXRechnung = false, includeLineItems = true, source = 'inline.xml' } = options;
    if (!xmlString || typeof xmlString !== 'string' || !xmlString.trim()) {
        return { source, isValid: false, error: 'Empty XML input', validatedAt: new Date().toISOString() };
    }

    let parsed;
    try {
        parsed = xmlParser.parse(xmlString);
    } catch (err) {
        return { source, isValid: false, error: `Malformed XML: ${err?.message || err}`, validatedAt: new Date().toISOString() };
    }

    let data;
    if (parsed.CrossIndustryInvoice) {
        data = extractCii(parsed.CrossIndustryInvoice);
    } else if (parsed.Invoice) {
        data = extractUbl(parsed.Invoice, 'Invoice');
    } else if (parsed.CreditNote) {
        data = extractUbl(parsed.CreditNote, 'CreditNote');
    } else {
        return {
            source,
            isValid: false,
            error: 'Unsupported XML root element (expected CrossIndustryInvoice, Invoice, or CreditNote)',
            validatedAt: new Date().toISOString(),
        };
    }

    const { format, profile, isXRechnung } = classifyProfile(data.guidelineId, data.syntax);
    const errors = [];
    const warnings = [];
    const addErr = (ruleId, field, message) => errors.push({ ruleId, field, message });
    const addWarn = (ruleId, field, message) => warnings.push({ ruleId, field, message });

    // EN 16931 Mandatory Business Terms
    if (!data.invoiceNumber) addErr('BR-02', 'invoiceNumber', 'Missing invoice number (BT-1).');
    if (!data.issueDate) addErr('BR-03', 'issueDate', 'Missing invoice issue date (BT-2).');
    else if (!isValidIsoDate(data.issueDate)) addErr('BR-03-FMT', 'issueDate', `Invalid invoice issue date format: "${data.issueDate}".`);
    if (!data.typeCode) addErr('BR-04', 'typeCode', 'Missing invoice type code (BT-3).');
    else if (!VALID_TYPE_CODES.has(data.typeCode)) addWarn('BR-04-CODE', 'typeCode', `Uncommon invoice type code "${data.typeCode}" (expected UNTDID 1001, e.g., 380 or 381).`);
    if (!data.currency) addErr('BR-05', 'currency', 'Missing invoice currency code (BT-5).');
    else if (!VALID_CURRENCIES.has(data.currency.toUpperCase())) addErr('BR-05-ISO', 'currency', `Invalid ISO-4217 currency code: "${data.currency}".`);
    if (!data.guidelineId) addWarn('BR-01', 'guidelineId', 'Missing specification identifier (BT-24 GuidelineID / CustomizationID).');

    // Seller & Buyer checks
    if (!data.seller.name) addErr('BR-06', 'seller.name', 'Missing Seller name (BT-27).');
    if (!data.seller.country || !/^[A-Z]{2}$/i.test(data.seller.country)) addErr('BR-09', 'seller.country', 'Missing or invalid 2-letter Seller country code (BT-40).');
    if (!data.seller.vatId && !data.seller.taxNumber) addErr('BR-CO-09', 'seller.vatId', 'Missing Seller VAT ID (BT-31) or tax registration number (BT-32).');
    if (!data.buyer.name) addErr('BR-07', 'buyer.name', 'Missing Buyer name (BT-44).');
    if (!data.buyer.country || !/^[A-Z]{2}$/i.test(data.buyer.country)) addErr('BR-11', 'buyer.country', 'Missing or invalid 2-letter Buyer country code (BT-55).');

    // German XRechnung BT-10 Buyer Reference / Leitweg-ID rule
    if (!data.buyerReference) {
        if (strictXRechnung || isXRechnung) {
            addErr('BR-DE-15', 'buyerReference', 'Missing Buyer Reference / Leitweg-ID (BT-10), mandatory for German XRechnung.');
        } else {
            addWarn('BR-DE-15', 'buyerReference', 'Buyer Reference (BT-10) is empty (required for German XRechnung B2G/strict B2B).');
        }
    }

    // Monetary totals checks
    const t = data.totals;
    if (t.taxBasisTotal === null) addErr('BR-13', 'totals.taxBasisTotal', 'Missing invoice total without VAT (BT-109).');
    if (t.grossTotal === null) addErr('BR-14', 'totals.grossTotal', 'Missing invoice total with VAT (BT-112).');
    if (t.duePayable === null) addErr('BR-15', 'totals.duePayable', 'Missing amount due for payment (BT-115).');
    if (t.taxBasisTotal !== null && t.taxTotal !== null && t.grossTotal !== null) {
        const expectedGross = round2(t.taxBasisTotal + t.taxTotal);
        if (!approxEq(expectedGross, t.grossTotal)) {
            addErr('BR-CO-15', 'totals.grossTotal', `Arithmetic mismatch: taxBasisTotal (${t.taxBasisTotal}) + taxTotal (${t.taxTotal}) = ${expectedGross}, expected grossTotal ${t.grossTotal}.`);
        }
    }
    if (t.grossTotal !== null && t.duePayable !== null) {
        const expectedDue = round2(t.grossTotal - (t.prepaidAmount || 0));
        if (!approxEq(expectedDue, t.duePayable)) {
            addErr('BR-CO-16', 'totals.duePayable', `Arithmetic mismatch: grossTotal (${t.grossTotal}) - prepaidAmount (${t.prepaidAmount}) = ${expectedDue}, expected duePayable ${t.duePayable}.`);
        }
    }

    // Line items cross-check
    if (data.lineItems.length > 0) {
        const lineSum = round2(data.lineItems.reduce((acc, it) => acc + (it.lineTotal || 0), 0));
        if (t.lineTotal !== null && !approxEq(lineSum, t.lineTotal)) {
            addErr('BR-CO-10', 'totals.lineTotal', `Sum of line item totals (${lineSum}) does not match header lineTotal (${t.lineTotal}).`);
        }
        for (const it of data.lineItems) {
            if (it.quantity !== null && it.unitPrice !== null && it.lineTotal !== null) {
                const expectedLine = round2(it.quantity * it.unitPrice);
                if (!approxEq(expectedLine, it.lineTotal)) {
                    addWarn('BR-LINE-SUM', `lineItems[${it.lineId}]`, `qty (${it.quantity}) * unitPrice (${it.unitPrice}) = ${expectedLine} differs from lineTotal (${it.lineTotal}).`);
                }
            }
        }
    } else if (profile !== 'MINIMUM' && profile !== 'BASIC WL') {
        addWarn('BR-16', 'lineItems', 'No invoice line items present (expected for EN 16931 / EXTENDED / XRechnung).');
    }

    const result = {
        source,
        isValid: errors.length === 0,
        format,
        profile,
        syntax: data.syntax,
        guidelineId: data.guidelineId,
        invoiceNumber: data.invoiceNumber,
        issueDate: data.issueDate,
        typeCode: data.typeCode,
        currency: data.currency,
        buyerReference: data.buyerReference,
        sellerName: data.seller.name,
        buyerName: data.buyer.name,
        grossTotal: t.grossTotal,
        seller: data.seller,
        buyer: data.buyer,
        totals: t,
        taxBreakdown: data.taxBreakdown,
        errorCount: errors.length,
        warningCount: warnings.length,
        errors,
        warnings,
        validatedAt: new Date().toISOString(),
        error: null,
    };

    if (includeLineItems) {
        result.lineItems = data.lineItems;
        result.csvLineItems = buildCsvLineItems(data.lineItems);
    }

    return result;
}

async function fetchBufferWithTimeout(url, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, {
            method: 'GET',
            redirect: 'follow',
            signal: controller.signal,
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; PackCropEInvoiceBot/1.0; +https://packcrop.com/)',
            },
        });
        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
        }
        const ab = await res.arrayBuffer();
        return { buffer: Buffer.from(ab), contentType: res.headers.get('content-type') || '' };
    } finally {
        clearTimeout(timer);
    }
}

export async function processInvoiceEntry(entry, options = {}) {
    const { timeoutSecs = 15, strictXRechnung = false, includeLineItems = true } = options;
    const timeoutMs = Math.max(5, Math.min(60, Number(timeoutSecs) || 15)) * 1000;

    try {
        if (typeof entry === 'string') {
            const trimmed = entry.trim();
            if (/^https?:\/\//i.test(trimmed)) {
                return await processInvoiceEntry({ url: trimmed }, options);
            }
            if (trimmed.startsWith('<')) {
                return validateInvoiceXml(trimmed, { strictXRechnung, includeLineItems, source: 'inline.xml' });
            }
            return { source: trimmed.slice(0, 40), isValid: false, error: 'String entry must be an HTTP/HTTPS URL or raw XML string.', validatedAt: new Date().toISOString() };
        }

        if (!entry || typeof entry !== 'object') {
            return { source: 'unknown', isValid: false, error: 'Invalid invoice entry.', validatedAt: new Date().toISOString() };
        }

        const source = String(entry.source || entry.url || 'inline-invoice').trim();
        let xmlString = null;

        if (entry.xml) {
            xmlString = String(entry.xml);
        } else if (entry.pdfBase64) {
            const cleanB64 = String(entry.pdfBase64).replace(/^data:application\/pdf;base64,/i, '').trim();
            const pdfBuf = Buffer.from(cleanB64, 'base64');
            xmlString = extractXmlFromPdfBuffer(pdfBuf);
            if (!xmlString) {
                return { source, isValid: false, error: 'No embedded ZUGFeRD / Factur-X / CrossIndustryInvoice XML found in PDF/A-3 buffer.', validatedAt: new Date().toISOString() };
            }
        } else if (entry.url) {
            const { buffer, contentType } = await fetchBufferWithTimeout(entry.url, timeoutMs);
            const looksPdf = contentType.includes('pdf') || entry.url.toLowerCase().endsWith('.pdf') || buffer.subarray(0, 5).toString('latin1') === '%PDF-';
            if (looksPdf) {
                xmlString = extractXmlFromPdfBuffer(buffer);
                if (!xmlString) {
                    return { source, isValid: false, error: 'Downloaded PDF does not contain an embedded ZUGFeRD / Factur-X XML invoice.', validatedAt: new Date().toISOString() };
                }
            } else {
                xmlString = buffer.toString('utf8');
            }
        } else {
            return { source, isValid: false, error: 'Provide one of: xml, pdfBase64, or url.', validatedAt: new Date().toISOString() };
        }

        return validateInvoiceXml(xmlString, { strictXRechnung, includeLineItems, source });
    } catch (err) {
        return {
            source: typeof entry === 'object' && entry ? String(entry.source || entry.url || 'invoice') : 'invoice',
            isValid: false,
            error: err?.name === 'AbortError' ? `Timeout after ${timeoutSecs}s` : String(err?.message || err),
            validatedAt: new Date().toISOString(),
        };
    }
}
