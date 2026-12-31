// SPDX-License-Identifier: MPL-2.0
/** How the VM runs the project. `maxClones` is `Infinity` for no limit. */
export interface RuntimeSettings {
    width: number;
    height: number;
    framerate: number;
    turbo: boolean;
    interpolation: boolean;
    highQualityPen: boolean;
    maxClones: number;
    fencing: boolean;
    miscLimits: boolean;
}

/**
 * What the single-HTML page lets an author choose. All of it goes into the HTML; nothing is written
 * into the project.
 */
export interface PackagerSettings {
    runtime: RuntimeSettings;
    /** Start the project without waiting for a click. */
    autoplay: boolean;
    controls: {greenFlag: boolean; stopAll: boolean; pause: boolean; fullscreen: boolean};
    loading: {progressBar: boolean; text: string; image: Blob | null; imageMode: 'normal' | 'stretch'};
    /** `#rrggbb` each. */
    colors: {background: string; foreground: string; accent: string};
    icon: Blob | null;
    /** Origins the output may reach; see `parseNetworkAddresses`. */
    network: string[];
}

/** The standard Packager's defaults. */
export const defaultPackagerSettings = (): PackagerSettings => ({
    runtime: {width: 480, height: 360, framerate: 30, turbo: false, interpolation: false, highQualityPen: false,
        maxClones: 300, fencing: true, miscLimits: true},
    autoplay: false,
    controls: {greenFlag: false, stopAll: false, pause: false, fullscreen: false},
    loading: {progressBar: true, text: '', image: null, imageMode: 'normal'},
    colors: {background: '#000000', foreground: '#ffffff', accent: '#ff4c4c'},
    icon: null,
    network: []
});

const refuse = (message: string): never => {throw Object.assign(new Error(message), {code: 'INVALID_PACKAGE_SETTINGS'});};

/**
 * Put the settings into the options of an actual TurboWarp Packager instance. The Packager writes
 * colors into the HTML as they are, so anything but `#rrggbb` is refused here.
 */
export function applyPackagerSettings(packager: any, {runtime, autoplay, controls, loading, colors, icon}: PackagerSettings) {
    for (const [name, value] of Object.entries(mergeRuntime(defaultPackagerSettings().runtime, runtime))) {
        if (value !== runtime[name as keyof RuntimeSettings]) refuse(`Invalid ${name}: ${runtime[name as keyof RuntimeSettings]}`);
    }
    for (const [name, color] of Object.entries(colors)) {
        if (!/^#[0-9a-f]{6}$/i.test(color)) refuse(`Invalid ${name} color: ${color}`);
    }
    for (const image of [loading.image, icon]) {
        if (image && !/^image\//.test(image.type)) refuse(`Not an image: ${(image as File).name || image.type || 'unknown type'}`);
    }
    const {options} = packager;
    const {width: stageWidth, height: stageHeight, ...rest} = runtime;
    Object.assign(options, {stageWidth, stageHeight, ...rest});
    options.autoplay = autoplay;
    options.controls = Object.fromEntries(Object.entries(controls).map(([name, enabled]) => [name, {enabled}]));
    options.loadingScreen = {...options.loadingScreen, ...loading};
    options.appearance = {...options.appearance, ...colors};
    options.app = {...options.app, icon};
    // The host's panel of checked extensions sits at the top right, over the full screen button.
    if (controls.fullscreen) options.custom = {...options.custom, css: 'body > .tw-plus-diagnostics{top:auto;bottom:4px}'};
    return packager;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const within = (low: number, high: number) => (value: unknown) => typeof value === 'number' && value >= low && value <= high;
const flag = (value: unknown) => typeof value === 'boolean';
const valid: Record<keyof RuntimeSettings, (value: unknown) => boolean> = {
    width: within(1, 4096), height: within(1, 4096), framerate: within(0, 240), turbo: flag, interpolation: flag, highQualityPen: flag,
    maxClones: within(0, Infinity), fencing: flag, miscLimits: flag
};
/** `base` with the usable values of `changes`. */
const mergeRuntime = (base: RuntimeSettings, changes: unknown): RuntimeSettings => ({...base,
    ...Object.fromEntries(Object.entries(isRecord(changes) ? changes : {})
        .filter(([name, value]) => Object.hasOwn(valid, name) && valid[name as keyof RuntimeSettings](value)))});

/** The settings the editor's VM runs with now, whether or not the project records them. */
export function editorRuntimeSettings(vm: unknown): Partial<RuntimeSettings> | null {
    const runtime = isRecord(vm) && isRecord(vm.runtime) ? vm.runtime : null;
    if (!runtime) return null;
    const {frameLoop, renderer, runtimeOptions} = runtime;
    const found = {
        width: runtime.stageWidth, height: runtime.stageHeight, framerate: isRecord(frameLoop) ? frameLoop.framerate : undefined,
        turbo: runtime.turboMode, interpolation: runtime.interpolationEnabled,
        highQualityPen: isRecord(renderer) ? renderer.useHighQualityRender : undefined,
        ...isRecord(runtimeOptions) && {maxClones: runtimeOptions.maxClones, fencing: runtimeOptions.fencing, miscLimits: runtimeOptions.miscLimits}
    };
    return Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined));
}

const MAGIC = ' // _twconfig_';
/** What an existing project carries in TurboWarp's settings comment. It is only read, never written. */
const recordedSettings = (project: unknown): Record<string, unknown> => {
    const targets = isRecord(project) && Array.isArray(project.targets) ? project.targets as unknown[] : [];
    const stage = targets.find((target): target is Record<string, unknown> => isRecord(target) && target.isStage === true);
    const comment = Object.values(isRecord(stage?.comments) ? stage.comments : {})
        .map(value => isRecord(value) && typeof value.text === 'string' ? value.text : '')
        .find(text => text.includes(MAGIC));
    const line = comment?.split('\n').find(text => text.endsWith(MAGIC));
    if (!line) return {};
    try {
        // TurboWarp records an unlimited number of clones as a bare Infinity, which JSON.parse refuses.
        const parsed: unknown = JSON.parse(line.slice(0, -MAGIC.length)
            .replace(/"(?:[^"\\]|\\.)*"|Infinity/g, token => token === 'Infinity' ? '1e999' : token));
        return isRecord(parsed) ? parsed : {};
    } catch {
        return {};
    }
};

/**
 * What the HTML of a project starts from: the editor's current settings when it hands the project
 * over, else those an existing project carries, else the defaults. `stageManaged` says that the
 * project's own stage settings decide the stage size, which the page then leaves alone.
 */
export function initialRuntimeSettings(project: unknown, editor?: unknown): {runtime: RuntimeSettings; stageManaged: boolean} {
    const {hq, runtimeOptions, plusStage, ...recorded} = recordedSettings(project);
    const carried = mergeRuntime(defaultPackagerSettings().runtime,
        {...recorded, highQualityPen: hq, ...isRecord(runtimeOptions) && runtimeOptions});
    // The Plus Editor keeps its stage settings in the storage of its stage extension; projects saved
    // earlier carry them in TurboWarp's settings comment.
    const storage = isRecord(project) && isRecord(project.extensionStorage) ? project.extensionStorage.plusstage : null;
    return {runtime: mergeRuntime(carried, editor), stageManaged: isRecord(storage) && isRecord(storage.settings) || isRecord(plusStage)};
}

/**
 * Host code for the HTML that applies the settings after the project loads, because the VM applies
 * the ones an existing project carries while loading it.
 */
export const runtimeSettingsScript = ({width, height, framerate, turbo, interpolation, highQualityPen, ...limits}: RuntimeSettings,
    stageManaged: boolean) => `
        vm.setTurboMode(${turbo});
        vm.setInterpolation(${interpolation});
        vm.setFramerate(${framerate});
        vm.renderer.setUseHighQualityRender(${highQualityPen});
        vm.setRuntimeOptions({maxClones: ${limits.maxClones}, fencing: ${limits.fencing}, miscLimits: ${limits.miscLimits}});
        ${stageManaged ? '' : `vm.setStageSize(${width}, ${height});`}`;
