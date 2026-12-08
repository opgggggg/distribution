const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");

// Check the production UI, including menu content rendered outside editor roots.
// The optional CSS overlay lets this audit run against a previous production build
// while developing styles; the final regression runs without overlays.
const root = path.resolve(process.env.DESKTOP_DIST_DIR || "als-office/apps/desktop/dist");
const output = process.env.APPEARANCE_OUTPUT_DIR || "/tmp/cubeoffice-appearance";
const overlays = (process.env.APPEARANCE_CSS_OVERLAYS || "").split(path.delimiter).filter(Boolean);
const formats = [
	"Word document",
	"Excel workbook",
	"PowerPoint presentation",
	"Visio drawing",
	"HTML",
	"Markdown document",
	"Adobe Illustrator document",
	"Photoshop document",
	"CubeOffice Notes",
];
const selectors = [
	".als-ofs-ui-ribbon-command-button:not(:disabled)",
	".als-ofs-ui-ribbon-tabs__tab",
	".als-ofs-ui-dropdown__trigger:not(:disabled)",
	".als-ofs-ui-menu__item:not([data-disabled]), .als-ofs-ui-dropdown__item:not(:disabled)",
	".als-ofs-ui-editor-dock__title",
	".als-ofs-docx-word-compare__label,.als-ofs-docx-word-merge__summary,.als-ofs-docx-word-merge__resolve,.als-ofs-docx-word-merge__resolve-context span,.als-ofs-docx-word-merge__resolve-index,.als-ofs-docx-office-editor__compare-index,.als-ofs-docx-office-editor__compare-badges > span",
	".als-ofs-xlsx-column-header,.als-ofs-xlsx-row-header,.als-ofs-xlsx-sheet-tab",
	".client-services-settings button, .client-services-settings a",
	".about-dialog button, .about-dialog__summary, .about-dialog__version, .about-dialog__formats span",
	".update-dialog button, .update-dialog__content p, .update-dialog__notes h3",
	".unsaved-dialog button, .unsaved-dialog__content p",
	".ai-connect__intro h3,.ai-connect__intro p,.ai-connect__app-copy strong,.ai-connect__app-copy small,.ai-connect button,.ai-connect__detail h3",
	".cube-ofd-trust",
];

async function audit(page, label, mode, results) {
	const measured = await page.locator(selectors.join(",")).evaluateAll((nodes) => {
		const parse = (s) => (s.match(/[\d.]+/g) || []).map(Number);
		const lum = (rgb) =>
			rgb
				.slice(0, 3)
				.map((v) => {
					v /= 255;
					return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
				})
				.reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
		return nodes
			.filter(
				(e) =>
					getComputedStyle(e).visibility === "visible" &&
					e.getBoundingClientRect().width > 0 &&
					e.getBoundingClientRect().height > 0,
			)
			.map((e) => {
				const style = getComputedStyle(e);
				let bg = [255, 255, 255];
				for (let p = e; p; p = p.parentElement) {
					const parentStyle = getComputedStyle(p);
					const gradient = parentStyle.backgroundImage.match(/rgba?\([^)]+\)/);
					const gradientColor = gradient ? parse(gradient[0]) : [];
					const c =
						gradientColor.length >= 3 && (gradientColor[3] ?? 1) > 0.95
							? gradientColor
							: parse(parentStyle.backgroundColor);
					if (c.length >= 3 && (c[3] ?? 1) > 0.95) {
						bg = c;
						break;
					}
				}
				const fg = parse(style.color),
					a = lum(fg),
					b = lum(bg);
				return {
					name: (e.getAttribute("aria-label") || e.textContent || e.className)
						.trim()
						.slice(0, 80),
					class: e.className,
					color: style.color,
					background: bg.slice(0, 3),
					contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
				};
			});
	});
	const failures = measured.filter((r) => r.contrast < 3);
	results.push({ label, mode, controls: measured.length, failures });
	await page.screenshot({
		path: path.join(output, mode + "-" + label.replace(/[^a-z0-9]/gi, "-") + ".png"),
	});
}

(async () => {
	await fs.mkdir(output, { recursive: true });
	const previewPath = path.resolve("als-office/packages/editor-ui/src/document-preview.ts");
	const captureModule = await require("esbuild").build({
		stdin: {
			contents: `export {captureDocumentPreview,withDocumentCaptureAppearance} from ${JSON.stringify(previewPath)};export {renderWordVisualFigurePng} from ${JSON.stringify(path.resolve("als-office/packages/docx/src/vue/word/render-visual-figure.ts"))};`,
			resolveDir: process.cwd(),
		},
		bundle: true,
		format: "esm",
		write: false,
		alias: { "@yaochn/als-office-editor-ui/document-preview": previewPath },
	});
	const nativeModule = await require("esbuild").build({
		stdin: {
			contents: `import {createApp} from 'vue';import About from './als-office/apps/desktop/src/AboutDialog.vue';import Updates from './als-office/apps/desktop/src/AppUpdateDialog.vue';import Unsaved from './als-office/apps/desktop/src/UnsavedChangesDialog.vue';import Connections from './als-office/apps/desktop/src/AiConnections.vue';
export function mountNativeUi(name){const host=document.createElement('div');host.className='desktop-app als-ofs-editor-ui';host.dataset.graphicsAppearance=document.documentElement.dataset.cubeofficeAppearance;if(name==='Connections')host.style.cssText='position:fixed;right:0;top:0;bottom:0;width:360px;overflow:auto;z-index:3000;display:block';document.body.append(host);const props={About:{version:'1.9.4',appName:'CubeOffice',aboutTitle:'About CubeOffice',logoUrl:document.querySelector('.desktop-titlebar__mark')?.src,copy:{close:'Close {app}',version:'Version {version}',description:'Your documents, open to an assistant',formatsLabel:'Supported formats',checkingForUpdates:'Checking…',checkForUpdates:'Check for updates',done:'Done'},isCheckingForUpdates:false,formatLabels:['DOCX','PPTX','AI','PSD','PDF','OFD'],autoUpdateEnabled:true,feedbackLabel:'Send feedback',diagnosticsLabel:'Diagnostics enabled'},Updates:{appName:'CubeOffice',language:'en',currentVersion:'1.9.4',checked:true,checking:false,update:null,downloading:false,downloaded:0,total:null,ready:false,installing:false,error:''},Unsaved:{name:'Audit.docx',title:'Save changes?',description:'Your changes will be lost if you close without saving.',saveLabel:'Save',savingLabel:'Saving…',discardLabel:'Discard',cancelLabel:'Cancel',error:'',canSave:true,busy:false},Connections:{language:'en'}};const app=createApp({About,Updates,Unsaved,Connections}[name],props[name]);app.mount(host);return ()=>{app.unmount();host.remove();};}`,
			resolveDir: process.cwd(),
		},
		bundle: true,
		format: "esm",
		write: false,
		plugins: [
			{
				name: "appearance-sfc",
				setup(build) {
					build.onResolve({ filter: /\/cli-control$/ }, (args) =>
						args.importer.endsWith("/AiConnections.vue")
							? { path: "connections-fixture", namespace: "appearance-fixture" }
							: undefined,
					);
					build.onLoad({ filter: /.*/, namespace: "appearance-fixture" }, () => ({
						contents: `export const connectAiApp=()=>{throw Error('No live connections in appearance audit')};export const disconnectAiApp=connectAiApp;export const listAiApps=async()=>[{id:'claude',name:'Claude Desktop',installed:true,state:'available',initials:'C',accent:'#dd805e'},{id:'codex',name:'ChatGPT / Codex',installed:true,state:'needs-attention',initials:'AI',accent:'#2563eb'}];export const officeSkillText=async()=>'Appearance audit connection instructions';`,
						loader: "js",
					}));
					build.onLoad({ filter: /\.vue$/ }, async (args) => {
						const { parse, compileScript } = require("vue/compiler-sfc");
						const source = await fs.readFile(args.path, "utf8");
						const { descriptor } = parse(source, { filename: args.path });
						const compiled = compileScript(descriptor, {
							id: "appearance-audit",
							inlineTemplate: true,
						});
						return {
							contents:
								compiled.content +
								'\nconst appearanceStyle=document.createElement("style");appearanceStyle.textContent=' +
								JSON.stringify(descriptor.styles.map((s) => s.content).join("\n")) +
								";document.head.append(appearanceStyle);",
							loader: "ts",
							resolveDir: path.dirname(args.path),
						};
					});
				},
			},
		],
	});
	const server = http.createServer(async (req, res) => {
		try {
			if (req.url === "/__appearance-native.js") {
				res.setHeader("Content-Type", "text/javascript");
				res.end(nativeModule.outputFiles[0].text);
				return;
			}
			if (req.url === "/__appearance-capture.js") {
				res.setHeader("Content-Type", "text/javascript");
				res.end(captureModule.outputFiles[0].text);
				return;
			}
			let f = path.join(
				root,
				decodeURIComponent(new URL(req.url, "http://localhost").pathname),
			);
			if (f.endsWith(path.sep)) f += "index.html";
			res.setHeader(
				"Content-Type",
				f.endsWith(".js")
					? "text/javascript"
					: f.endsWith(".css")
						? "text/css"
						: f.endsWith(".wasm")
							? "application/wasm"
							: f.endsWith(".html")
								? "text/html"
								: "application/octet-stream",
			);
			res.end(await fs.readFile(f));
		} catch {
			res.statusCode = 404;
			res.end();
		}
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	const browser = await chromium.launch({ channel: "chrome", headless: true });
	const results = [];
	try {
		for (const mode of ["dark", "light"]) {
			const context = await browser.newContext({
				viewport: { width: 1440, height: 960 },
				colorScheme: mode === "dark" ? "light" : "dark",
			});
			await context.addInitScript(
				(mode) => localStorage.setItem("cubeoffice.graphics.appearance", mode),
				mode,
			);
			for (const format of process.env.APPEARANCE_FILE_ONLY ||
			process.env.APPEARANCE_SETTINGS_ONLY
				? []
				: formats.filter(
						(format) =>
							!process.env.APPEARANCE_NEW_ONLY ||
							format === process.env.APPEARANCE_NEW_ONLY,
					)) {
				const page = await context.newPage();
				const errors = [];
				page.on("pageerror", (e) => errors.push(e.message));
				await page.goto("http://127.0.0.1:" + server.address().port);
				await page.locator(".desktop-app").waitFor();
				for (const file of overlays)
					await page.addStyleTag({ content: await fs.readFile(file, "utf8") });
				await page.getByRole("button", { name: /^New$/ }).first().click();
				await page.getByRole("menuitem", { name: new RegExp(format) }).click();
				await page.waitForFunction(
					() =>
						document.querySelector(
							".desktop-artifact-tab,.als-ofs-ui-editor-shell,.vector-editor,.cube-notes",
						) || document.querySelector('[role="dialog"]'),
					null,
					{ timeout: 30000 },
				);
				// Wait for the new document's renderer rather than measuring the landing page.
				await page.waitForTimeout(900);
				await audit(page, format, mode, results);
				if (format === "Excel workbook") {
					const cell = page.locator(".als-ofs-xlsx-cell").first();
					await cell.hover();
					assert.equal(
						await cell.evaluate((e) => getComputedStyle(e).backgroundColor),
						mode === "dark" ? "rgb(53, 51, 64)" : "rgb(232, 236, 240)",
						"cell hover follows application appearance",
					);
					await page.mouse.move(0, 0);
				}

				const tabs = await page.locator("button.als-ofs-ui-ribbon-tabs__tab:visible").all();
				for (const tab of tabs) {
					const name = (await tab.innerText()).trim();
					await tab.click();
					await audit(page, format + "-" + name, mode, results);
				}
				if (format === "Word document") {
					await page
						.locator('.als-ofs-ui-editor-dock__rail-tool[aria-label="Outline"]')
						.click();
					await audit(page, "Word-outline", mode, results);
					const dockColor = await page
						.locator(".als-ofs-docx-office-editor__dock-body")
						.first()
						.evaluate((e) => getComputedStyle(e).backgroundColor);
					assert.equal(
						dockColor,
						mode === "dark" ? "rgb(36, 36, 46)" : "rgb(255, 255, 255)",
						"outline body follows theme",
					);
					const paper = page.locator(".als-ofs-docx-word-page").first();
					const authoredStyle = await paper.getAttribute("style");
					assert.equal(
						await paper.evaluate((e) => getComputedStyle(e).filter),
						mode === "dark" ? "invert(1) hue-rotate(180deg)" : "none",
					);
					await page.emulateMedia({ media: "print" });
					assert.equal(
						await paper.evaluate((e) => getComputedStyle(e).filter),
						"none",
						"reading colors must not affect printed pages",
					);
					assert.equal(
						await paper.getAttribute("style"),
						authoredStyle,
						"reading appearance must not rewrite page formatting",
					);
					await page.emulateMedia({ media: "screen" });
					// Original-font and general format menus are actual portalled UI.
					await page
						.locator("button.als-ofs-ui-ribbon-tabs__tab")
						.filter({ hasText: /^Home$/ })
						.click();
					const font = page.getByRole("button", { name: "Font family", exact: true });
					if ((await font.count()) && (await font.isEnabled())) {
						await font.click();
						await audit(page, "Word-font-menu", mode, results);
						await page.keyboard.press("Escape");
					}
				}
				if (format === "Word document") {
					await page.evaluate(() => {
						const fixture = document.createElement("section");
						fixture.id = "compare-theme-fixture";
						fixture.className = "als-ofs-editor-ui als-ofs-docx-office-editor";
						fixture.style.cssText =
							"position:fixed;right:16px;top:190px;width:340px;height:auto;min-height:0;z-index:5000;display:block;background:var(--als-ofs-ui-surface);padding:12px";
						fixture.innerHTML =
							'<div class="als-ofs-docx-word-compare__label">Comparison label <span>Context</span></div><div class="als-ofs-docx-word-merge"><div class="als-ofs-docx-word-merge__summary">Merge summary</div><div class="als-ofs-docx-word-merge__resolve"><span class="als-ofs-docx-word-merge__resolve-index">1</span><div class="als-ofs-docx-word-merge__resolve-context"><span>Resolve context</span></div></div></div><span class="als-ofs-docx-office-editor__compare-index">2</span><div class="als-ofs-docx-office-editor__compare-badges"><span>Unchanged</span></div>';
						document.body.append(fixture);
					});
					await audit(page, "Word-compare-surfaces", mode, results);
					await page.evaluate(() =>
						document.getElementById("compare-theme-fixture").remove(),
					);
				}
				assert.deepEqual(errors, [], format + " must not throw while changing ribbon tabs");
				await page.close();
			}
			// Exercise the real file-open path; only the filesystem picker/read is
			// substituted. Format parsing and rendering use the production kernels.
			const JSZip = require("jszip");
			const epub = new JSZip();
			epub.file("mimetype", "application/epub+zip");
			epub.file(
				"META-INF/container.xml",
				'<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
			);
			epub.file(
				"book.opf",
				'<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">appearance</dc:identifier><dc:title>Appearance audit</dc:title><dc:language>en</dc:language></metadata><manifest><item id="page" href="page.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="page"/></spine></package>',
			);
			epub.file(
				"page.xhtml",
				'<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Audit</title></head><body><h1>Theme audit</h1><p>Readable body text.</p></body></html>',
			);
			const { ofd } = await import(path.resolve("packages/ofd/tests/fixtures.mjs"));
			const docx = new JSZip();
			docx.file(
				"[Content_Types].xml",
				'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
			);
			docx.file(
				"_rels/.rels",
				'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
			);
			docx.file(
				"word/document.xml",
				'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:b/><w:sz w:val="40"/></w:rPr><w:t>Body appearance audit</w:t></w:r></w:p><w:p><w:r><w:t>Readable text, preserved document formatting.</w:t></w:r></w:p><w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:shd w:fill="A6CAED"/></w:tcPr><w:p><w:r><w:t>Authored blue fill</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:shd w:fill="FFFF00"/></w:tcPr><w:p><w:r><w:t>Authored yellow fill</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>',
			);
			const fixtures = [
				[
					"Audit.png",
					Buffer.from(
						"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
						"base64",
					),
					".als-ofs-image-editor",
				],
				[
					"Body.docx",
					await docx.generateAsync({ type: "nodebuffer" }),
					".als-ofs-docx-word-page",
				],
				[
					"Audit.pdf",
					await fs.readFile(
						"als-office/packages/pdf/tests/fixtures/ai-readable-sample.pdf",
					),
					".als-ofs-pdf-viewer",
				],
				[
					"Audit.ofd",
					Buffer.from(await ofd("Theme audit").arrayBuffer()),
					".cube-ofd-viewer",
				],
				["Audit.epub", await epub.generateAsync({ type: "nodebuffer" }), ".cubexp-epub"],
				[
					"Audit.js",
					Buffer.from(
						'const message = "Readable code"; // Theme audit\nconsole.log(message);',
					),
					".cubexp-text-editor",
				],
				["Audit.csv", Buffer.from("Name,Value\nTheme,42"), ".als-ofs-xlsx-office-editor"],
				["Audit.tsv", Buffer.from("Name\tValue\nTheme\t42"), ".als-ofs-xlsx-office-editor"],
				[
					"Audit.rtf",
					Buffer.from("{\\rtf1\\ansi Theme audit\\par Readable body text.}"),
					".als-ofs-docx-word-page",
				],
			];
			for (const [name, bytes, surface] of fixtures.filter(
				([name]) =>
					!process.env.APPEARANCE_SETTINGS_ONLY &&
					!process.env.APPEARANCE_NEW_ONLY &&
					(!process.env.APPEARANCE_FILE_ONLY ||
						process.env.APPEARANCE_FILE_ONLY.split(",").includes(name)),
			)) {
				const filePage = await context.newPage();
				await filePage.goto("http://127.0.0.1:" + server.address().port);
				await filePage.locator(".desktop-app").waitFor();
				await filePage.evaluate(
					({ name, bytes }) => {
						window.isTauri = true;
						window.__TAURI_INTERNALS__ = {
							invoke: async (command) => {
								if (command === "plugin:dialog|open") return "/appearance/" + name;
								if (command === "plugin:fs|stat")
									return { size: bytes.length, isFile: true, mtime: null };
								if (command === "plugin:fs|read_file") {
									window.isTauri = false;
									return bytes;
								}
								return null;
							},
						};
					},
					{ name, bytes: [...bytes] },
				);
				await filePage
					.getByRole("button", { name: /^Open…|^Open\.\.\.$/ })
					.first()
					.click();
				try {
					await filePage.locator(surface).first().waitFor({ timeout: 30000 });
				} catch (error) {
					await filePage.screenshot({
						path: path.join(output, name + "-open-error.png"),
					});
					console.error(await filePage.locator("body").innerText());
					throw error;
				}
				await filePage.waitForTimeout(500);
				if (name === "Body.docx") {
					const colors = await filePage.evaluate(async () => {
						const {
							captureDocumentPreview,
							withDocumentCaptureAppearance,
							renderWordVisualFigurePng,
						} = await import("/__appearance-capture.js");
						const page = document.querySelector(".als-ofs-docx-word-page");
						const picture = document.createElement("img");
						const swatch = document.createElement("canvas");
						swatch.width = 40;
						swatch.height = 40;
						const ctx = swatch.getContext("2d");
						ctx.fillStyle = "#ff0000";
						ctx.fillRect(0, 0, 40, 40);
						picture.src = swatch.toDataURL();
						picture.className = "als-ofs-docx-word-inline--picture";
						picture.style.cssText =
							"position:absolute;left:100px;top:250px;width:40px;height:40px;--als-ofs-docx-word-picture-color-filter:grayscale(1)";
						picture.dataset.wordNodeId = "appearance-picture";
						page.append(picture);
						await picture.decode().catch((error) => {
							throw Error("Fixture image decode: " + error.message);
						});
						const screenFilter = getComputedStyle(picture).filter;
						const pixel = async (data, x = 0, y = 0) => {
							const image = new Image();
							image.src = data;
							await image.decode().catch((error) => {
								throw Error("Captured pixels decode: " + error.message);
							});
							const canvas = document.createElement("canvas");
							canvas.width = image.width;
							canvas.height = image.height;
							const context = canvas.getContext("2d");
							context.drawImage(image, 0, 0);
							return [...context.getImageData(x, y, 1, 1).data];
						};
						const jpeg = await captureDocumentPreview(page.parentElement).catch(
							(error) => {
								throw Error("Preview capture: " + error.message);
							},
						);
						const figure = await renderWordVisualFigurePng(
							page,
							{ drawingIds: ["appearance-picture"], blockIds: [] },
							{ scale: 1 },
						).catch((error) => {
							throw Error("Figure capture: " + error.message);
						});

						const figureUrl = URL.createObjectURL(figure.blob);
						let figurePixel;
						try {
							figurePixel = await pixel(figureUrl, 20, 20);
						} finally {
							URL.revokeObjectURL(figureUrl);
						}
						let failed = false;
						try {
							await withDocumentCaptureAppearance(page, async () => {
								throw Error("intentional");
							});
						} catch {
							failed = true;
						}
						const restored = !page.hasAttribute("data-als-ofs-capturing");
						const other = document.createElement("div");
						other.className = "als-ofs-docx-word-page";
						other.style.backgroundColor = "white";
						page.parentElement.append(other);
						const before = getComputedStyle(other).filter;
						const isolated = await withDocumentCaptureAppearance(
							page,
							async () =>
								page.getAttribute("data-als-ofs-capturing") === "true" &&
								!document.documentElement.hasAttribute("data-als-ofs-capturing") &&
								getComputedStyle(page).filter === "none" &&
								getComputedStyle(other).filter === before,
						);
						other.remove();
						picture.remove();
						return {
							screenFilter,
							previewPixel: await pixel(jpeg, 10, 10),
							figurePixel,
							failed,
							restored,
							isolated,
						};
					});
					assert.match(
						colors.screenFilter,
						/grayscale\(1\)/,
						"authored picture effects survive dark reading",
					);
					assert.ok(
						colors.previewPixel.slice(0, 3).every((v) => v > 240),
						"recent previews keep white authored paper",
					);
					assert.ok(
						Math.max(...colors.figurePixel.slice(0, 3)) -
							Math.min(...colors.figurePixel.slice(0, 3)) <
							3 && colors.figurePixel.slice(0, 3).every((v) => Math.abs(v - 54) < 12),
						"AI figure captures preserve grayscale",
					);
					assert.ok(
						colors.failed && colors.restored && colors.isolated,
						"failed captures restore reading appearance",
					);
				}
				if (name === "Audit.epub") {
					await filePage.waitForFunction(
						(mode) =>
							getComputedStyle(document.querySelector(".cubexp-epub")).colorScheme ===
							mode,
						mode,
					);
				}
				if (name === "Audit.pdf") {
					const bg = await filePage
						.locator(".als-ofs-pdf-viewer__viewport")
						.evaluate((e) => getComputedStyle(e).backgroundColor);
					assert.equal(
						bg,
						mode === "dark" ? "rgb(25, 26, 32)" : "rgb(234, 232, 241)",
						"PDF uses explicit appearance despite opposite OS theme",
					);
				}
				await audit(filePage, name, mode, results);
				if (name === "Body.docx")
					await filePage
						.locator(".als-ofs-docx-office-editor")
						.screenshot({ path: path.join(output, mode + "-Body-editor.png") });
				await filePage.close();
			}
			if (process.env.APPEARANCE_FILE_ONLY || process.env.APPEARANCE_NEW_ONLY) {
				await context.close();
				continue;
			}
			const page = await context.newPage();
			await page.goto("http://127.0.0.1:" + server.address().port);
			await page.locator(".desktop-app").waitFor();
			for (const file of overlays)
				await page.addStyleTag({ content: await fs.readFile(file, "utf8") });
			for (const name of ["About", "Updates", "Unsaved", "Connections"]) {
				await page.evaluate(async (name) => {
					const { mountNativeUi } = await import("/__appearance-native.js");
					window.appearanceUnmount = mountNativeUi(name);
				}, name);
				await page.waitForTimeout(100);
				await audit(page, "Native-" + name, mode, results);
				await page.evaluate(() => window.appearanceUnmount());
			}
			if (await page.locator(".desktop-app-menu__trigger").count()) {
				await page.locator(".desktop-app-menu__trigger").click();
				await page.getByRole("menuitem", { name: /^About / }).click();
				await page.locator(".about-dialog").waitFor();
				await audit(page, "About", mode, results);
				await page.locator(".about-dialog__close").click();
				await page.locator(".desktop-app-menu__trigger").click();
				const update = page.getByRole("menuitem", { name: /Check for updates/i });
				if (await update.count()) {
					await update.click();
					await page.locator(".update-dialog").waitFor();
					await audit(page, "Updates", mode, results);
					await page.locator(".update-dialog__close").click();
				} else await page.keyboard.press("Escape");
			}
			// Only the trust service is mocked; the real settings components render the
			// populated native-only section without touching this machine's certificates.
			await page.evaluate(() => {
				window.isTauri = true;
				window.__TAURI_INTERNALS__ = {
					invoke: async (command, args) => {
						if (command === "profile_service_call" && args.method === "trust.list")
							return {
								systemRoots: true,
								onlineRevocation: true,
								requireRevocation: true,
								anchors: [],
							};
						if (command === "profile_service_call" && args.method === "capabilities")
							return {
								media: { available: false, profileNotes: [] },
								printing: { available: true, backend: "cups" },
							};
						return null;
					},
				};
			});
			await page.keyboard.press("Control+,");
			await page.getByRole("dialog").waitFor();
			const appearance = page.getByRole("button", { name: "Appearance", exact: true });
			const selectAppearance = async (value) => {
				await appearance.click();
				await page.getByRole("menuitemcheckbox", { name: value, exact: true }).click();
			};
			await selectAppearance(mode === "dark" ? "Light" : "Dark");
			await page.waitForFunction(
				(expected) => document.documentElement.dataset.cubeofficeAppearance === expected,
				mode === "dark" ? "light" : "dark",
			);
			await selectAppearance("Follow System");
			await page.emulateMedia({ colorScheme: mode });
			await page.waitForFunction(
				(expected) => document.documentElement.dataset.cubeofficeAppearance === expected,
				mode,
			);
			await selectAppearance(mode === "dark" ? "Dark" : "Light");

			await audit(page, "Settings-top", mode, results);
			await page.locator(".cube-ofd-trust").scrollIntoViewIfNeeded();
			assert.ok(
				await page.locator(".cube-ofd-trust input[type=checkbox]").count(),
				"native trust settings must actually render",
			);
			await audit(page, "Settings-trust", mode, results);
			await page.getByRole("button", { name: "Send feedback", exact: true }).click();
			await audit(page, "Feedback", mode, results);
			await page.close();
			await context.close();
		}
		await fs.writeFile(path.join(output, "audit.json"), JSON.stringify(results, null, 2));
		const failures = results.filter((r) => r.failures.length);
		console.log(
			JSON.stringify(
				{
					screens: results.length,
					controls: results.reduce((n, r) => n + r.controls, 0),
					failures,
				},
				null,
				2,
			),
		);
		assert.deepEqual(
			failures,
			[],
			"visible enabled chrome must have readable foreground/background contrast",
		);
	} finally {
		await browser.close();
		await new Promise((r) => server.close(r));
	}
})().catch((e) => {
	console.error(e);
	process.exitCode = 1;
});
