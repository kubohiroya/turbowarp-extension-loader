import type {} from '@kubohiroya/turbowarp-plus-editor-test-runtime/page';
import {createPreviewVmWithDispatch} from '@kubohiroya/turbowarp-extension-loader/scratch-vm/runtime';

async function checkPreview() {
    const host = await EditorRuntime.start(document.querySelector<HTMLElement>('#workspace')!);
    const {dispatch} = EditorRuntime.vmModules;
    const {runtime, extensions} = dispatch.services;
    const preview = createPreviewVmWithDispatch(EditorRuntime.VirtualMachine, dispatch);
    try {
        return {
            isolated: preview.runtime !== host.vm.runtime && 'extensionManager' in host.vm &&
                preview.extensionManager !== host.vm.extensionManager,
            restored: runtime === dispatch.services.runtime && extensions === dispatch.services.extensions,
            canLoad: await preview.securityManager.canLoadExtensionFromProject('https://example.invalid/'),
            canLoadBuiltin: await Promise.resolve().then(() => preview.extensionManager.loadExtensionIdSync('pen'))
                .then(() => true, () => false),
            canLoadUrl: await preview.extensionManager.loadExtensionURL('https://example.invalid/').then(() => true, () => false),
            registration: host.registerExtension({getInfo: () => ({id: 'afterpreview', name: 'After preview', blocks: []})})
        };
    } finally {
        preview.quit();
    }
}

declare global {
    interface Window {checkPreview: typeof checkPreview}
}
window.checkPreview = checkPreview;
