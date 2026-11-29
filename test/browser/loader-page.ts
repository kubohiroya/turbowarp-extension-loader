import type {} from '@kubohiroya/turbowarp-plus-editor-test-runtime/page';
import Zip from '@turbowarp/jszip';
import {createExtensionLoader, createFetchPort, LoaderError} from '@kubohiroya/turbowarp-extension-loader';
import {createExtensionAuthoringController, createVMExtensionRegistrar, setExtensionAuthoringHost,
    type ScratchVM} from '@kubohiroya/turbowarp-extension-loader/scratch-vm';
import {createScratchVMExtensionHost} from '@kubohiroya/turbowarp-extension-loader/scratch-vm/extension-host';

async function loadExtension(url: string, sha256: string) {
    const {vm}: {vm: ScratchVM} = await EditorRuntime.start(document.querySelector<HTMLElement>('#workspace')!);
    const registrar = createVMExtensionRegistrar(vm, {vmModules: EditorRuntime.vmModules});
    let authorized = 0;
    const loader = createExtensionLoader({
        registrar,
        fetcher: createFetchPort(),
        trustProvider: {async authorize(resolved) {
            authorized++;
            return {allowed: true, scope: 'digest', sha256: resolved.sha256};
        }}
    });
    let code: string | null = null;
    let cause: string | null = null;
    try {
        await loader.load({schemaVersion: 1, extensions: [{id: 'browserfixture',
            source: {type: 'remote-non-cacheable', url}, execution: 'unsandboxed', sha256}]});
    } catch (error) {
        if (!(error instanceof LoaderError)) throw error;
        code = error.code;
        cause = error.cause instanceof Error ? error.cause.name : null;
    }
    const primitive = vm.runtime.getOpcodeFunction('browserfixture_value');
    return {code, cause, authorized, executed: vm.browserFixtureExecutions ?? 0,
        registered: vm.extensionManager.isExtensionLoaded('browserfixture'), value: primitive?.({}, {}) ?? null};
}

async function holdDevelopmentUpdate(cancel: boolean) {
    const {vm}: {vm: ScratchVM} = await EditorRuntime.start(document.querySelector<HTMLElement>('#workspace')!, {project: {
        targets: [{isStage: true, name: 'Stage', variables: {counter: ['counter', 7]}, lists: {},
            broadcasts: {}, blocks: {}, comments: {}, costumes: [], sounds: [], currentCostume: 0}],
        monitors: [], extensions: [], meta: {semver: '3.0.0', vm: '0.2.0', agent: 'Update hold fixture'}
    }});
    let sessionApprovals = 0;
    let policyChecks = 0;
    const installHost = createScratchVMExtensionHost({zip: Zip,
        createPermissionUI: () => ({
            requestApproval: async () => {throw new Error('A development session must supply its own approval');},
            diagnostics: () => {}, dispose: () => {}
        }),
        openReview: () => ({decisions: null}), closeReview: () => {}
    });
    const host = installHost(vm, {enabled: true, vmModules: EditorRuntime.vmModules,
        createAuthoring: createExtensionAuthoringController, setAuthoringHost: setExtensionAuthoringHost,
        canLoadVerifiedCode: async () => {policyChecks++; return true;}});
    if (!('authoring' in host) || !host.authoring) throw new Error('Authoring host was not installed');
    const authoring = host.authoring;
    const bytes = new TextEncoder().encode(`Scratch.extensions.register({
        getInfo() {return {id: 'heldfixture', name: 'Held fixture', blocks: [
            {opcode: 'value', blockType: Scratch.BlockType.REPORTER, text: 'value'}]};},
        value() {return 42;}
    });`);
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        value => value.toString(16).padStart(2, '0')).join('');
    const hold = authoring.holdExtensionUpdates();
    const caller = new AbortController();
    const originalStage = vm.runtime.getTargetForStage();
    try {
        const updating = authoring.applyDevelopmentBuild({id: 'heldfixture', sha256: digest, bytes}, async () => {
            sessionApprovals++;
            return true;
        }, {signal: caller.signal}).then(() => null, (error: {code: string}) => error.code);
        await new Promise(resolve => setTimeout(resolve, 25));
        const before = {sessionApprovals, policyChecks,
            registered: vm.extensionManager.isExtensionLoaded('heldfixture'),
            sameStage: vm.runtime.getTargetForStage() === originalStage};
        // A foreground run may edit state; the resumed update must snapshot that latest state.
        originalStage.variables.counter.value = 73;
        vm.emit('PROJECT_CHANGED');
        if (cancel) caller.abort();
        hold.release();
        const code = await updating;
        const primitive = vm.runtime.getOpcodeFunction('heldfixture_value');
        const archive = await Zip.loadAsync(await vm.saveProjectSb3('arraybuffer'));
        const savedCode = archive.file('extensions/heldfixture.js');
        return {before, code, sessionApprovals, policyChecked: policyChecks > 0,
            registered: vm.extensionManager.isExtensionLoaded('heldfixture'),
            value: primitive ? await primitive({}, {}) : null,
            state: vm.runtime.getTargetForStage().variables.counter.value,
            savedCode: savedCode ? await savedCode.async('string') : null,
            expectedCode: new TextDecoder().decode(bytes)};
    } finally {
        hold.release();
        await host.dispose();
        vm.runtime.dispose();
    }
}

declare global {
    interface Window {
        loadBrowserExtension: typeof loadExtension;
        holdDevelopmentUpdate: typeof holdDevelopmentUpdate;
    }
}
window.loadBrowserExtension = loadExtension;
window.holdDevelopmentUpdate = holdDevelopmentUpdate;
