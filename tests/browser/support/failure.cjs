const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

// Run before closing the test contexts so an assertion or a Playwright timeout
// records what the page actually showed. Keep the original test error on failure.
async function saveBrowserFailure(browser, directory, name, error) {
  try {
    directory ||= path.join(os.tmpdir(), 'wqv-browser');
    await fs.mkdir(directory, { recursive: true });
    const prefix = 'failure-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80);
    const pages = browser.contexts().flatMap(context => context.pages());
    const records = await Promise.all(pages.map(async (page, index) => {
      const screenshot = `${prefix}-${index + 1}.png`;
      const [state, messages, errors, shot] = await Promise.allSettled([
        page.locator('html').evaluate(html => ({
          language: html.lang, ready: document.readyState, title: document.title,
          heading: document.querySelector('#result-heading')?.textContent,
          detail: document.querySelector('#result-detail')?.textContent,
          thumbnails: document.querySelectorAll('#gallery .thumbnail').length,
          guideLabels: Array.from(document.querySelectorAll('.document-icon, #watch-guide'), node => node.textContent.trim()),
        }), undefined, { timeout: 2000 }),
        page.consoleMessages(), page.pageErrors(),
        page.screenshot({ path: path.join(directory, screenshot), timeout: 2000 }),
      ]);
      return {
        url: page.url(), state: state.status === 'fulfilled' ? state.value : String(state.reason),
        console: messages.status === 'fulfilled' ? messages.value.map(m => m.type() + ' ' + m.text()) : String(messages.reason),
        errors: errors.status === 'fulfilled' ? errors.value.map(String) : String(errors.reason),
        screenshot: shot.status === 'fulfilled' ? screenshot : String(shot.reason),
      };
    }));
    const file = path.join(directory, prefix + '.json');
    await fs.writeFile(file, JSON.stringify({ name, error: error.stack ?? String(error), pages: records }, null, 2));
    console.error('Browser failure details:', file);
  } catch (diagnosticError) {
    console.error('Could not save browser failure details:', diagnosticError);
  }
}
module.exports = { saveBrowserFailure };
