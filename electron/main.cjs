const { app, BrowserWindow, Menu, dialog, protocol, session, shell } = require("electron");
const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");

const SCHEME = "app";
const APP_HOST = "phitogether.fun";
const APP_URL = `${SCHEME}://${APP_HOST}/index.html`;
const DIST_DIR = path.join(app.getAppPath(), "dist");

const MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".wasm": "application/wasm",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".flac": "audio/flac",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".zip": "application/zip",
    ".txt": "text/plain; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".yml": "text/yaml; charset=utf-8",
    ".yaml": "text/yaml; charset=utf-8",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".map": "application/json; charset=utf-8",
};

protocol.registerSchemesAsPrivileged([
    {
        scheme: SCHEME,
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            corsEnabled: true,
            stream: true,
        },
    },
]);

app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

let mainWindow = null;

async function serveDist(request) {
    try {
        const url = new URL(request.url);
        if (url.host !== APP_HOST) return new Response("Not Found", { status: 404 });
        let relativePath = decodeURIComponent(url.pathname);
        if (!relativePath || relativePath === "/") relativePath = "/index.html";
        const filePath = path.normalize(path.join(DIST_DIR, relativePath));
        if (filePath !== DIST_DIR && !filePath.startsWith(DIST_DIR + path.sep)) {
            return new Response("Forbidden", { status: 403 });
        }
        const stats = await fs.promises.stat(filePath);
        if (!stats.isFile()) return new Response("Not Found", { status: 404 });

        const headers = {
            "Content-Type":
                MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream",
            "Accept-Ranges": "bytes",
            "Cache-Control": "no-cache",
        };
        const range = request.headers.get("range");
        if (range) {
            const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
            if (match) {
                const hasStart = match[1] !== "";
                const hasEnd = match[2] !== "";
                let start = hasStart ? parseInt(match[1], 10) : 0;
                let end = hasStart && hasEnd ? parseInt(match[2], 10) : stats.size - 1;
                if (!hasStart) {
                    start = Math.max(0, stats.size - parseInt(match[2] || "0", 10));
                    end = stats.size - 1;
                }
                if (
                    Number.isNaN(start) ||
                    Number.isNaN(end) ||
                    start < 0 ||
                    start > end ||
                    start >= stats.size
                ) {
                    return new Response(null, {
                        status: 416,
                        headers: { "Content-Range": `bytes */${stats.size}` },
                    });
                }
                end = Math.min(end, stats.size - 1);
                headers["Content-Range"] = `bytes ${start}-${end}/${stats.size}`;
                headers["Content-Length"] = String(end - start + 1);
                const stream = Readable.toWeb(fs.createReadStream(filePath, { start, end }));
                return new Response(stream, { status: 206, headers });
            }
        }
        headers["Content-Length"] = String(stats.size);
        const stream = Readable.toWeb(fs.createReadStream(filePath));
        return new Response(stream, { status: 200, headers });
    } catch {
        return new Response("Not Found", { status: 404 });
    }
}

function installMenu() {
    const template = [
        { label: "File", submenu: [{ role: "quit" }] },
        {
            label: "Edit",
            submenu: [
                { role: "undo" },
                { role: "redo" },
                { type: "separator" },
                { role: "cut" },
                { role: "copy" },
                { role: "paste" },
                { role: "selectAll" },
            ],
        },
        {
            label: "View",
            submenu: [
                { role: "reload" },
                { role: "toggleDevTools" },
                { type: "separator" },
                { role: "togglefullscreen" },
            ],
        },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function configureSession() {
    const ses = session.defaultSession;
    ses.webRequest.onBeforeRequest((details, callback) => {
        if (
            details.url.startsWith("https://www.googletagmanager.com/") ||
            details.url.startsWith("https://www.google-analytics.com/")
        ) {
            callback({ cancel: true });
            return;
        }
        callback({});
    });
    ses.webRequest.onHeadersReceived(
        {
            urls: ["https://phira.5wyxi.com/*", "https://phira-cdn.5wyxi.com/*"],
        },
        (details, callback) => {
            const headers = { ...(details.responseHeaders || {}) };
            for (const name of Object.keys(headers)) {
                if (name.toLowerCase() === "access-control-allow-origin") delete headers[name];
            }
            headers["Access-Control-Allow-Origin"] = ["*"];
            headers["Access-Control-Allow-Headers"] = ["*"];
            callback({ responseHeaders: headers });
        }
    );
    ses.on("will-download", (event, item) => {
        item.setSaveDialogOptions({
            title: "保存文件",
            defaultPath: path.join(app.getPath("downloads"), item.getFilename()),
        });
    });
}

function createWindow() {
    const iconPath = path.join(__dirname, "icon.png");
    mainWindow = new BrowserWindow({
        width: 1280,
        height: 720,
        minWidth: 960,
        minHeight: 540,
        title: "PhiTogether",
        backgroundColor: "#3662af",
        icon: fs.existsSync(iconPath) ? iconPath : undefined,
        autoHideMenuBar: true,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            spellcheck: false,
            backgroundThrottling: false,
        },
    });

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//i.test(url)) shell.openExternal(url);
        return { action: "deny" };
    });

    mainWindow.webContents.on("will-navigate", (event, url) => {
        if (!url.startsWith(`${SCHEME}://${APP_HOST}/`)) {
            event.preventDefault();
            if (/^https?:\/\//i.test(url)) shell.openExternal(url);
        }
    });

    mainWindow.webContents.on("before-input-event", (event, input) => {
        if (input.type !== "keyDown") return;
        if (input.key === "F11") {
            mainWindow.setFullScreen(!mainWindow.isFullScreen());
            event.preventDefault();
        } else if (input.key === "F12") {
            mainWindow.webContents.toggleDevTools();
            event.preventDefault();
        }
    });

    mainWindow.webContents.on("did-fail-load", (event, code, description) => {
        console.error(`[PhiTogether] failed to load: ${code} ${description}`);
    });

    mainWindow.on("closed", () => {
        mainWindow = null;
    });

    mainWindow.loadURL(APP_URL);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
    app.quit();
} else {
    app.on("second-instance", () => {
        if (!mainWindow) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
    });

    app.whenReady().then(() => {
        if (process.platform === "win32") app.setAppUserModelId("fun.phitogether.desktop");
        protocol.handle(SCHEME, serveDist);
        configureSession();
        installMenu();
        createWindow();

        app.on("activate", () => {
            if (BrowserWindow.getAllWindows().length === 0) createWindow();
        });
    });

    app.on("window-all-closed", () => {
        if (process.platform !== "darwin") app.quit();
    });
}
