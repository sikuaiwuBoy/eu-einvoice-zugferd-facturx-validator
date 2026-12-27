import { Actor } from 'apify';
import { processInvoiceEntry } from './validator.js';

await Actor.init();

const input = (await Actor.getInput()) || {};
const {
    invoices = [],
    strictXRechnung = false,
    includeLineItems = true,
    timeoutSecs = 15,
} = input;

const items = Array.isArray(invoices) ? invoices : [];
if (items.length === 0) {
    console.log('No invoices provided in input.invoices.');
    await Actor.exit();
}

let validatedCount = 0;
let failedCount = 0;

for (let i = 0; i < items.length; i += 1) {
    console.log(`[${i + 1}/${items.length}] Validating invoice...`);
    const result = await processInvoiceEntry(items[i], {
        strictXRechnung,
        includeLineItems,
        timeoutSecs,
    });
    if (!result.error) {
        validatedCount += 1;
        // Charge Pay-Per-Event ONLY on successfully parsed/validated invoices (zero charge on fetch/parse errors).
        await Actor.pushData(result, 'invoice-validated');
    } else {
        failedCount += 1;
        await Actor.pushData(result);
    }
}

console.log(`Completed validation: ${validatedCount} validated (charged), ${failedCount} failed (free).`);
await Actor.exit();
