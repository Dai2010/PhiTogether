import { msgHandler } from "@utils/js/msgHandler";
import { getConstructorName } from "@utils/js/common";
import { Utils } from "@utils/js/utils";
import ploading from "@utils/js/ploading.js";

/** @param {Error} error */
const sysError = (e, error, message) => {
    const type = getConstructorName(error);
    let message2 = String(error);
    let detail = String(error);
    if (error instanceof Error) {
        const stack = error.stack || "Stack not available";
        if (error.name === type) message2 = error.message;
        else message2 = `${error.name}: ${error.message}`;
        const idx = stack.indexOf(message2) + 1;
        if (idx) detail = `${message2}\n${stack.slice(idx + message2.length)}`;
        else detail = `${message2}\n    ${stack.split("\n").join("\n    ")}`; //Safari
    }
    if (message) message2 = message;
    const errMessage = `[${type}] ${message2.split("\n")[0]}`;
    const errDetail = `[${type}] ${detail}`;
    if (/(orientation|Decoding)/.test(errMessage)) return;
    ploading.r();
    msgHandler.sendError(errMessage, Utils.escapeHTML(errDetail));
};
self.addEventListener("error", e => sysError(e, e.error, e.message));
self.addEventListener("unhandledrejection", e => sysError(e, e.reason));
