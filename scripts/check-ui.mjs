import { chromium } from '@playwright/test';
import { existsSync } from 'node:fs';
const edgeExecutable = process.env.ASTROLABE_EDGE_PATH ||
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const browser = await chromium.launch({
  ...(existsSync(edgeExecutable) ? { executablePath: edgeExecutable } : { channel: 'msedge' }),
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--no-proxy-server', '--no-first-run']
});
const baseUrl = process.env.ASTROLABE_UI_URL || 'http://127.0.0.1:1420';
function rgb(value) {
  const channels = value.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  if (!channels || channels.length !== 3) throw new Error(`Cannot parse colour: ${value}`);
  return channels.map(channel => {
    const normalized = channel / 255;
    return normalized <= .04045 ? normalized / 12.92 : ((normalized + .055) / 1.055) ** 2.4;
  });
}
function contrast(foreground, background) {
  const a = rgb(foreground), b = rgb(background);
  const luminance = values => .2126 * values[0] + .7152 * values[1] + .0722 * values[2];
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + .05) / (dark + .05);
}
async function assertButtonContrast(page, selector) {
  const colours = await page.locator(selector).evaluate(element => {
    const style = getComputedStyle(element);
    return { foreground: style.color, background: style.backgroundColor };
  });
  const ratio = contrast(colours.foreground, colours.background);
  if (ratio < 7) throw new Error(`${selector} contrast is only ${ratio.toFixed(2)}:1 (${colours.foreground} on ${colours.background})`);
  console.log(`${selector} contrast: ${ratio.toFixed(2)}:1`);
}
async function starLabelSnapshot(page, selector) {
  return page.locator(selector).evaluateAll(nodes => nodes.map(node => ({
    text: node.textContent?.trim() ?? '',
    x: node.getAttribute('x'),
    y: node.getAttribute('y'),
    anchor: node.getAttribute('text-anchor')
  })).sort((a, b) =>
    a.text.localeCompare(b.text) || Number(a.x) - Number(b.x) || Number(a.y) - Number(b.y)
  ));
}
function assertLabelsUnchanged(step, selector, before, after) {
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error(`${step} moved or changed ${selector}`);
  }
}
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.locator('.app-shell').waitFor();
  console.log('Loaded app shell');
  await assertButtonContrast(page, '.welcome-upload');
  await page.screenshot({ path: '.tools/welcome.png' });
  await page.getByRole('button', { name: '先看看示例' }).click();
  console.log('Loaded example');
  await page.locator('.constellation-row').first().waitFor();
  await page.waitForFunction(() => {
    const button = document.querySelector('.solve-button');
    return button instanceof HTMLButtonElement && !button.disabled;
  });
  await page.waitForTimeout(300);
  await assertButtonContrast(page, '.solve-button');
  await page.screenshot({ path: '.tools/example.png' });
  console.log('Checked recognition view');
  await page.getByRole('button', { name: /^影像处理/ }).click();
  await page.locator('.processing-frame canvas').waitFor();
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.processing-frame canvas');
    return canvas instanceof HTMLCanvasElement && canvas.width > 100 && canvas.height > 100;
  });
  await page.getByRole('button', { name: /银河核心/ }).click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: '.tools/processing.png' });
  console.log('Checked processing view');
  await page.getByRole('button', { name: /^图像堆栈/ }).click();
  await page.locator('.stack-stage').waitFor();
  if (!(await page.getByRole('button', { name: /快速预堆栈/ }).isDisabled())) throw new Error('Single-frame quick stack should be disabled');
  await page.screenshot({ path: '.tools/stack.png' });
  console.log('Checked stacking view');
  await page.getByRole('button', { name: /^星野识别/ }).click();
  console.log('Constellations:', await page.locator('.constellation-row').count());
  const lines = page.locator('polyline');
  console.log('Projected line paths:', await lines.count());
  const annotationSwitches = page.locator('.annotation-settings-section [data-slot="switch"]');
  const chineseLabels = page.locator('.star-chinese-label');
  const designationLabels = page.locator('.star-designation-label');
  const chineseBeforeConstellationToggle = await starLabelSnapshot(page, '.star-chinese-label');
  const designationBeforeConstellationToggle = await starLabelSnapshot(page, '.star-designation-label');
  annotationSwitches.nth(2).click();
  await page.waitForTimeout(100);
  if (await page.locator('.constellation-label').count()) {
    throw new Error('Constellation-name toggle did not hide labels');
  }
  assertLabelsUnchanged(
    'Constellation-name toggle',
    '.star-chinese-label',
    chineseBeforeConstellationToggle,
    await starLabelSnapshot(page, '.star-chinese-label')
  );
  assertLabelsUnchanged(
    'Constellation-name toggle',
    '.star-designation-label',
    designationBeforeConstellationToggle,
    await starLabelSnapshot(page, '.star-designation-label')
  );
  annotationSwitches.nth(2).click();
  await page.waitForTimeout(100);
  await page.getByRole('switch', { name: '显示星座连线' }).click();
  if (await lines.count()) throw new Error('Line toggle did not hide paths');
  await page.getByRole('switch', { name: '显示星座连线' }).click();
  await page.getByRole('switch', { name: '显示星座名称' }).click();
  if (await page.locator('.constellation-label').count()) throw new Error('Constellation name toggle did not hide labels');
  await page.getByRole('switch', { name: '显示星座名称' }).click();
  const designationBeforeChineseToggle = await starLabelSnapshot(page, '.star-designation-label');
  annotationSwitches.nth(3).click();
  await page.waitForTimeout(100);
  if (await chineseLabels.count()) throw new Error('Chinese-name toggle did not hide its labels');
  if (!(await designationLabels.count())) throw new Error('Hiding Chinese names also hid Bayer labels');
  assertLabelsUnchanged(
    'Chinese-name toggle',
    '.star-designation-label',
    designationBeforeChineseToggle,
    await starLabelSnapshot(page, '.star-designation-label')
  );
  annotationSwitches.nth(3).click();
  await page.waitForTimeout(100);

  const chineseBeforeDesignationToggle = await starLabelSnapshot(page, '.star-chinese-label');
  annotationSwitches.nth(4).click();
  await page.waitForTimeout(100);
  if (await designationLabels.count()) throw new Error('Bayer toggle did not hide its labels');
  if (!(await chineseLabels.count())) throw new Error('Hiding Bayer labels also hid Chinese names');
  assertLabelsUnchanged(
    'Bayer-label toggle',
    '.star-chinese-label',
    chineseBeforeDesignationToggle,
    await starLabelSnapshot(page, '.star-chinese-label')
  );
  annotationSwitches.nth(4).click();
  await page.waitForTimeout(100);
  console.log(
    `Independent label switches passed: ${await chineseLabels.count()} Chinese, ` +
    `${await designationLabels.count()} Bayer placements`
  );
  await page.locator('.con-select').first().click();
  await page.getByRole('button', { name: '仅显示所选星座' }).click();
  console.log('Isolated constellation overlays:', await page.locator('.constellation-overlay').count());
  await page.getByRole('button', { name: '显示全部', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出标注图片' }).click();
  await (await download).saveAs('.tools/export.png');
  const statusFont = await page.locator('.canvas-status .image-status').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  if (statusFont < 12) throw new Error(`Status bar text too small: ${statusFont}`);
  await page.getByRole('button', { name: '关闭当前照片', exact: true }).click();
  if (await page.locator('.photo-stage').count()) throw new Error('Photo did not close');
  if (!(await page.getByRole('button', { name: '开始识别星空' }).isDisabled())) throw new Error('Solve still enabled after closing photo');
  await page.getByRole('button', { name: '先看看示例' }).click();
  await page.locator('.photo-stage').waitFor();
  await page.keyboard.press('Control+w');
  if (await page.locator('.photo-stage').count()) throw new Error('Ctrl+W did not close photo');
  await page.getByRole('button', { name: '先看看示例' }).click();
  await page.locator('.photo-stage').waitFor();
  await page.getByRole('button', { name: '关闭照片', exact: true }).click();
  if (await page.locator('.photo-stage').count()) throw new Error('Toolbar close did not close photo');
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('UI layers, PNG export, close/reopen, Ctrl+W and readable status passed. No page errors.');
} finally { await browser.close(); }
