import { FileUploadPage } from '../page-objects/FileUploadPage';
import { SearchPage } from '../page-objects/SearchPage';
import { expect, test } from '../utils/base-test';

test.describe('File Upload Wizard', { tag: ['@full-stack', '@search'] }, () => {
  test('uploads a CSV with field type override into a new source and opens in search', async ({
    page,
  }) => {
    const uploadPage = new FileUploadPage(page);
    const searchPage = new SearchPage(page);
    const suffix = Date.now();
    const nowIso = new Date().toISOString();
    const marker = `csv-marker-${suffix}`;

    const csvContent = [
      'timestamp,status_code,service,message',
      `${nowIso},200,checkout,${marker}-alpha`,
      `${nowIso},201,checkout,${marker}-beta`,
      `${nowIso},500,payments,${marker}-gamma`,
    ].join('\n');

    await uploadPage.goto();
    await uploadPage.selectFileBuffer({
      name: `orders-${suffix}.csv`,
      mimeType: 'text/csv',
      content: csvContent,
    });

    await uploadPage.overrideFieldType('status_code', 'String');
    await uploadPage.proceedToTargetStep();
    await uploadPage.chooseNewSource(
      `Uploaded CSV ${suffix}`,
      `uploaded-csv-${suffix}`.slice(0, 28),
    );
    await uploadPage.startImportAndWaitForCompletion('3');
    await uploadPage.openInSearch();

    await expect(searchPage.table.firstRow).toBeVisible({ timeout: 15_000 });
  });

  test('uploads a multiline log file into a new source and opens in search', async ({
    page,
  }) => {
    const uploadPage = new FileUploadPage(page);
    const searchPage = new SearchPage(page);
    const suffix = Date.now();
    const nowIso = new Date().toISOString();

    const logContent = [
      `${nowIso} INFO [main] com.example.OrderService - Order ${suffix} received`,
      `${nowIso} ERROR [worker-1] com.example.OrderService - Failed order ${suffix}`,
      `java.lang.IllegalStateException: Payment gateway timeout`,
      `\tat com.example.OrderService.charge(OrderService.java:84)`,
    ].join('\n');

    await uploadPage.goto();
    await uploadPage.selectFileBuffer({
      name: `service-${suffix}.log`,
      mimeType: 'text/plain',
      content: logContent,
    });

    await uploadPage.proceedToTargetStep();
    await uploadPage.chooseNewSource(
      `Uploaded Logs ${suffix}`,
      `uploaded-logs-${suffix}`.slice(0, 28),
    );
    await uploadPage.startImportAndWaitForCompletion('2');
    await uploadPage.openInSearch();

    await expect(searchPage.table.firstRow).toBeVisible({ timeout: 15_000 });
  });
});
