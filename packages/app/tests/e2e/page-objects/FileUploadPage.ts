import { expect, Locator, Page } from '@playwright/test';

export class FileUploadPage {
  readonly page: Page;
  readonly container: Locator;
  readonly accessDeniedAlert: Locator;
  readonly fileInput: Locator;
  readonly previewStep: Locator;
  readonly previewNextButton: Locator;
  readonly targetStep: Locator;
  readonly targetModeControl: Locator;
  readonly newSourceNameInput: Locator;
  readonly newSourceAliasInput: Locator;
  readonly startImportButton: Locator;
  readonly importStatusStep: Locator;
  readonly jobStatusBadge: Locator;
  readonly rowsWrittenText: Locator;
  readonly openInSearchButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.container = page.getByTestId('file-upload-page');
    this.accessDeniedAlert = page.getByTestId('upload-access-denied');
    this.fileInput = page.getByLabel('Upload file input');
    this.previewStep = page.getByTestId('upload-preview-step');
    this.previewNextButton = page.getByTestId('upload-preview-next-btn');
    this.targetStep = page.getByTestId('upload-target-step');
    this.targetModeControl = page.getByTestId('upload-target-mode-control');
    this.newSourceNameInput = page.getByTestId('upload-new-source-name-input');
    this.newSourceAliasInput = page.getByTestId(
      'upload-new-source-alias-input',
    );
    this.startImportButton = page.getByTestId('upload-start-import-btn');
    this.importStatusStep = page.getByTestId('upload-import-status-step');
    this.jobStatusBadge = page.getByTestId('upload-job-status-badge');
    this.rowsWrittenText = page.getByTestId('upload-rows-written');
    this.openInSearchButton = page.getByTestId('upload-open-in-search-btn');
  }

  async goto() {
    await this.page.goto('/upload');
    await expect(this.container).toBeVisible();
  }

  async selectFileBuffer(opts: {
    name: string;
    mimeType: string;
    content: string;
  }) {
    await this.fileInput.setInputFiles({
      name: opts.name,
      mimeType: opts.mimeType,
      buffer: Buffer.from(opts.content, 'utf8'),
    });
    await expect(this.previewStep).toBeVisible({ timeout: 15_000 });
  }

  async overrideFieldType(fieldName: string, optionLabel: string) {
    const select = this.page.getByTestId(`field-type-select-${fieldName}`);
    await select.click();
    await this.page
      .getByRole('option', { name: optionLabel, exact: true })
      .click();
  }

  async proceedToTargetStep() {
    await this.previewNextButton.click();
    await expect(this.targetStep).toBeVisible();
  }

  async chooseNewSource(name: string, alias: string) {
    await this.targetModeControl
      .getByText('New source', { exact: true })
      .click();
    await this.newSourceNameInput.fill(name);
    await this.newSourceAliasInput.fill(alias);
  }

  async startImportAndWaitForCompletion(expectedWritten: string) {
    await expect(this.startImportButton).toBeEnabled({ timeout: 10_000 });
    await this.startImportButton.click();
    // The import request provisions the new collection and index first and only
    // returns once they are online; the API bounds that wait at 60 s by default.
    await expect(this.importStatusStep).toBeVisible({ timeout: 90_000 });
    await expect(this.jobStatusBadge).toHaveText('completed', {
      timeout: 60_000,
    });
    await expect(this.rowsWrittenText).toHaveText(expectedWritten);
  }

  async openInSearch() {
    await this.openInSearchButton.click();
    await this.page.waitForURL('**/search?source=*');
  }
}
