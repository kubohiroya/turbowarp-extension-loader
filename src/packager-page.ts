// SPDX-License-Identifier: MPL-2.0
import {createFetchPort, type ResolvedCode, type Manifest} from './index.js';
import {applyPackagerSettings, customExtensions, findBuiltinConflict, initialRuntimeSettings, packagePlusHTML, packagePlusZIP, packagerPageMessages, pinCustomExtensions, prepareBuiltinPackage, prepareOfflinePackage, type CustomExtensionError} from './packager.js';
import {createProjectIO, type ArchiveLimits, type ZipConstructor} from './project-codec.js';
import {createSessionTrustProvider, type SessionTrustOptions} from './session-trust.js';
import {createPackagerPageView} from './packager-page-view.js';

export interface PackagerPageOptions {
    document: Document;
    editorURL: string;
    zip: ZipConstructor;
    archiveOptions: ArchiveLimits & Record<string, number>;
    createPackager(): any;
    runtimeBundle: string;
    scaffoldingAssets: Record<string, string>;
    ui: {requestApproval: SessionTrustOptions['requestApproval']; diagnostics: (event: {type: string; [key: string]: unknown}) => void};
    trusted: {catalog: {isRevoked?(sha256: string): Promise<boolean>; isTrustedCode(code: ResolvedCode): Promise<boolean>}; listDigests(manifest: Manifest): Promise<string[]>};
    embedProjectData(bytes: Uint8Array, project: Record<string, unknown>): Promise<Uint8Array>;
    withBusy<T>(operation: () => Promise<T>): Promise<T>;
    withoutBusy<T>(operation: () => Promise<T>): Promise<T>;
    /**
     * IDs of the extensions the host's runtime bundle registers itself. A project without a Plus
     * Manifest that uses one of them, and no custom extension URL, is packaged with that runtime.
     */
    builtinExtensions?: readonly string[];
}

export function mountPackagerPage(options: PackagerPageOptions) {
    const {document, zip: JSZip, archiveOptions: extensionProjectArchiveOptions, ui,
        trusted: plusTrustedExtensions, runtimeBundle: bundledRuntime, scaffoldingAssets: bundledAssets,
        embedProjectData: embedPackagedProjectData} = options;
    const window = document.defaultView!;
    const location = window.location;
    const URL = window.URL;
    const content = createPackagerPageView(document, options.editorURL);
    const text = packagerPageMessages('ja');
    const withWaitCursor = (_documents: Document[], operation: () => Promise<unknown>) => options.withBusy(operation);
    const withoutWaitCursor = (_document: Document, operation: () => Promise<boolean>) => options.withoutBusy(operation);
    let disposed = false;
    const status = document.querySelector<HTMLElement>('[data-testid="plus-package-status"]')!;
    const file = document.querySelector<HTMLInputElement>('[data-testid="plus-package-file"]')!;
    const generate = document.querySelector<HTMLButtonElement>('[data-testid="plus-package-generate"]')!;
    const storage = document.querySelector<HTMLSelectElement>('[data-testid="plus-package-storage"]')!;
    const format = document.querySelector<HTMLSelectElement>('[data-testid="plus-package-format"]')!;
    const zipNote = document.querySelector<HTMLElement>('[data-testid="plus-package-zip-note"]')!;
    const resources = document.querySelector<HTMLInputElement>('[data-testid="plus-package-resources"]')!;
    const download = document.querySelector<HTMLAnchorElement>('[data-testid="plus-package-download"]')!;
    const runtimeNote = document.querySelector<HTMLElement>('[data-testid="plus-package-runtime"]')!;
    let input: unknown;
    /** The custom extensions the editor ran in the sandbox; a file does not say. */
    let sandboxedExtensions = new Set<unknown>();
    let title = 'TurboWarp Plus';
    let stageManaged = false;
    /** Settles once the settings of the received project are in the form. */
    let runtimeReady = Promise.resolve();
    let currentURL: string | undefined;
    let pending = false;
    const setInput = (bytes: unknown, name: unknown, sandboxed: unknown = [], editorRuntime?: unknown) => {
        if (pending || disposed) return;
        input = bytes;
        sandboxedExtensions = new Set(Array.isArray(sandboxed) ? sandboxed : []);
        title = String(name || 'TurboWarp Plus').replace(/\.sb3$/i, '');
        status.textContent = text.selected(title);
        generate.disabled = false;
        download.hidden = true;
        runtimeReady = showRuntimeSettings(bytes, editorRuntime);
    };
    const showRuntimeSettings = async (bytes: unknown, editorRuntime: unknown) => {
        runtimeNote.hidden = true;
        let project: unknown;
        try {
            project = (await createProjectIO({zip: JSZip, ...extensionProjectArchiveOptions}).prepare(bytes, {shareArchive: true})).originalArchive?.project;
        } catch { /* generation reports a project it cannot read */ }
        if (disposed || input !== bytes) return;
        const initial = initialRuntimeSettings(project, editorRuntime);
        stageManaged = initial.stageManaged;
        content.setRuntime(initial.runtime, stageManaged);
        if (!project) return;
        runtimeNote.textContent = text.runtimeSettings(initial.runtime, stageManaged, Boolean(editorRuntime));
        runtimeNote.hidden = false;
    };
    const onSettings = () => {
        if (download.hidden) return;
        // The link still holds the HTML made with the earlier settings.
        download.hidden = true;
        status.textContent = text.settingsChanged;
    };
    const onFormat = () => {
        zipNote.hidden = format.value !== 'zip';
        onSettings();
    };
    const onFile = async () => {
        const selected = file.files?.[0];
        if (!selected || pending) return;
        generate.disabled = true;
        download.hidden = true;
        try {
            // The core checks Blob.size before reading or inflating the selected file.
            await withWaitCursor([document], () => createProjectIO({zip: JSZip, ...extensionProjectArchiveOptions}).prepare(selected));
            if (!disposed && file.files?.[0] === selected) setInput(selected, selected.name);
        } catch (caught) {
            const error = caught as Error & {code?: string};
            if (disposed || file.files?.[0] !== selected) return;
            input = null;
            runtimeNote.hidden = true;
            status.textContent = text.readFailed(error);
        }
    };
    const onMessage = (event: MessageEvent) => {
        if (event.origin !== location.origin || event.source !== window.opener) return;
        const data = event.data && event.data.twPlusPackage;
        if (!data || data.type !== 'project' || !(data.bytes instanceof ArrayBuffer)) return;
        setInput(new Uint8Array(data.bytes), data.name, data.sandboxed, data.runtime);
    };
    if (window.opener) window.opener.postMessage({twPlusPackage: {type: 'ready'}}, location.origin);

    const onGenerate = async () => {
        if (disposed || pending) return;
        if (!input || !resources.checked) {
            status.textContent = text.chooseProject;
            return;
        }
        pending = true;
        generate.disabled = true;
        storage.disabled = true;
        format.disabled = true;
        download.hidden = true;
        try {
            await runtimeReady;
            // Checked while enabled: a disabled field is never invalid.
            if (disposed || !content.checkSettings()) return;
            content.settings.disabled = true;
            await withWaitCursor([document], () => generateHTML(input));
        } finally {
            pending = false;
            storage.disabled = false;
            format.disabled = false;
            content.settings.disabled = false;
            generate.disabled = false;
        }
    };

    async function generateHTML(received: unknown) {
        // What the host's catalog lists is trusted like TurboWarp's official gallery, as in the Editor.
        const trusted = plusTrustedExtensions.catalog;
        const trustProvider = createSessionTrustProvider({requestApproval: async (code, options) =>
            !(await trusted.isRevoked?.(code.actualSHA256)) &&
            (await trusted.isTrustedCode(code) || withoutWaitCursor(document, () => ui.requestApproval(code, options)))});
        try {
            status.textContent = text.verifying;
            const io = createProjectIO({zip: JSZip, ...extensionProjectArchiveOptions});
            let project = received;
            let prepared = await io.prepare(project, {shareArchive: true});
            // A transient failure is retried for a few seconds; say so instead of looking stuck. How
            // many attempts there are in all comes from the Loader, so this page does not have to know
            // the retry settings to say "2 of 3".
            const onRetry = ({url, attempt, attempts, delayMs}: {url: string; attempt: number; attempts: number; delayMs: number}) => {
                status.textContent = text.retrying(url, attempt + 1, attempts);
                ui.diagnostics({
                    type: 'retry',
                    attempt: attempt + 1,
                    attempts,
                    delayMs,
                    message: url
                });
            };
            // Neither Packager starts a mix of Plus and custom extensions as it is saved, so the copy
            // that goes into the HTML carries the custom ones as Plus extensions. A project of custom
            // extensions alone is the standard Packager's.
            const original = prepared.originalArchive?.project;
            if (customExtensions(original).length && (prepared.manifest || findBuiltinConflict(original, options.builtinExtensions ?? []))) {
                project = await pinCustomExtensions(project, {zip: JSZip, archiveOptions: extensionProjectArchiveOptions,
                    fetchImpl: window.fetch.bind(window), onRetry,
                    execution: id => sandboxedExtensions.has(id) ? 'sandboxed' : 'unsandboxed'});
                prepared = await io.prepare(project, {shareArchive: true});
            }
            const builtin = prepared.manifest ? null : await prepareBuiltinPackage(project, {zip: JSZip,
                archiveOptions: extensionProjectArchiveOptions, builtinExtensions: options.builtinExtensions ?? []});
            if (!prepared.manifest && !builtin) throw new Error(text.noManifest);
            const resourceDependencies = Object.fromEntries((prepared.manifest?.extensions ?? []).map(spec => [spec.id, [] as never[]]));
            // A project of built-ins has no extension source to fetch: its bytes go into the HTML as they are.
            const compiled = builtin ?? await prepareOfflinePackage(project, {
                fetcher: createFetchPort(window.fetch.bind(window), {onRetry}), trustProvider, diagnostics: ui.diagnostics
            }, {zip: JSZip, archiveOptions: extensionProjectArchiveOptions, resourceDependencies});
            const embeddedProjectData = storage.value === 'embedded-data';
            const projectBytes = embeddedProjectData ?
                await embedPackagedProjectData(compiled.projectBytes, compiled.project) : compiled.projectBytes;
            const runtimeBundle = bundledRuntime;
            const trustedDigests = await plusTrustedExtensions.listDigests(compiled.manifest);
            const packager = options.createPackager();
            packager.options.app.windowTitle = title;
            const settings = content.readSettings();
            applyPackagerSettings(packager, settings);
            const zipped = format.value === 'zip';
            const packaged = {...compiled, projectBytes};
            const packageOptions = {runtimeBundle, scaffoldingAssets: bundledAssets, trustedDigests, embeddedProjectData,
                runtime: {settings: settings.runtime, stageManaged}, network: settings.network,
                archiveOptions: extensionProjectArchiveOptions};
            const result = zipped ? await packagePlusZIP(packager, packaged, {...packageOptions, zip: JSZip}) :
                await packagePlusHTML(packager, packaged, packageOptions);
            if (disposed) return;
            if (currentURL) URL.revokeObjectURL(currentURL);
            currentURL = URL.createObjectURL(new Blob([result.data], {type: result.type}));
            download.href = currentURL;
            download.download = `${title}.${zipped ? 'zip' : 'html'}`;
            download.hidden = false;
            status.textContent = `${zipped ? text.zipGenerated : ''}${text.generated(trustedDigests.length === compiled.manifest.extensions.length)}`;
        } catch (caught) {
            const error = caught as Error & {code?: string};
            status.textContent = error.code === 'CUSTOM_EXTENSION_UNAVAILABLE' ?
                text.customUnavailable(error as CustomExtensionError) : text.refused(error);
            ui.diagnostics({type: 'error', code: error.code, message: error.message});
        } finally {
            trustProvider.revokeAll();
        }
    }

    file.addEventListener('change', onFile);
    window.addEventListener('message', onMessage);
    generate.addEventListener('click', onGenerate);
    storage.addEventListener('change', onSettings);
    format.addEventListener('change', onFormat);
    content.settings.addEventListener('input', onSettings);
    const dispose = () => {
        disposed = true;
        file.removeEventListener('change', onFile);
        window.removeEventListener('message', onMessage);
        generate.removeEventListener('click', onGenerate);
        window.removeEventListener('pagehide', dispose);
        if (currentURL) URL.revokeObjectURL(currentURL);
        content.dispose();
    };
    window.addEventListener('pagehide', dispose, {once: true});
    return {dispose};
}
