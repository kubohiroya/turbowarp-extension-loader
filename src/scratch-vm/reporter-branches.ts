// SPDX-License-Identifier: MPL-2.0
import type {ScratchVM} from './vm.js';

/** The VM names the inputs that hold a script SUBSTACK, SUBSTACK2, and so on. */
const BRANCH_INPUT_PREFIX = 'SUBSTACK';
const prepared = new WeakSet<object>();

/**
 * Lets the compiler handle a value block that holds a script. The compiler reads every input of an
 * extension's value block as a value, also the script, and then gives up on the whole script the block
 * is in. The interpreter, and the compiler for command blocks, leave such inputs out; so does this.
 */
export const leaveOutReporterBranches = (ScriptTreeGenerator: ScratchVM) => {
    const prototype = ScriptTreeGenerator?.prototype;
    const descend = prototype?.descendCompatLayerInput;
    if (typeof descend !== 'function' || prepared.has(prototype)) return;
    prepared.add(prototype);
    prototype.descendCompatLayerInput = function (block: ScratchVM) {
        const inputs = Object.entries(block.inputs);
        const values = inputs.filter(([name]) => !name.startsWith(BRANCH_INPUT_PREFIX));
        return descend.call(this, values.length === inputs.length ?
            block :
            {...block, inputs: Object.fromEntries(values)});
    };
};
