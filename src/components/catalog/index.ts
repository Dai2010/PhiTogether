import { PhiZoneAPI as phizoneApi } from "@community/phizone";
import { fetchPhiraCharts, phiraChartToSong } from "@components/phira/api";

const DB_NAME = "PTv0Catalog";
const STORE_NAME = "catalog";

export interface CatalogData {
    updatedAt: number;
    pz?: { songs: any[] };
    pt?: { songs: any[] };
    phira?: { songs: any[] };
}

export interface CatalogMeta {
    updatedAt: number;
    pz: number;
    pt: number;
    phira: number;
}

let memoryCatalog: CatalogData | null | undefined;

function openCatalogDB(): Promise<IDBDatabase> {
    return new Promise((res, rej) => {
        if (!window.indexedDB) return rej(new Error("IndexedDB Not Found"));
        const req = window.indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME))
                db.createObjectStore(STORE_NAME, { keyPath: "id" });
        };
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
    });
}

export async function loadCatalog(force = false): Promise<CatalogData | null> {
    if (!force && memoryCatalog !== undefined) return memoryCatalog;
    try {
        const db = await openCatalogDB();
        const value = await new Promise<any>((res, rej) => {
            const tx = db.transaction(STORE_NAME, "readonly");
            const req = tx.objectStore(STORE_NAME).get("main");
            req.onsuccess = () => res(req.result || null);
            req.onerror = () => rej(req.error);
        });
        db.close();
        memoryCatalog = value && value.data ? value.data : null;
    } catch {
        memoryCatalog = null;
    }
    return memoryCatalog;
}

async function saveCatalogData(data: CatalogData): Promise<void> {
    const db = await openCatalogDB();
    await new Promise<void>((res, rej) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put({ id: "main", data });
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
    });
    db.close();
    memoryCatalog = data;
}

export async function getCatalogMeta(): Promise<CatalogMeta | null> {
    const catalog = await loadCatalog();
    if (!catalog) return null;
    return {
        updatedAt: catalog.updatedAt,
        pz: catalog.pz?.songs?.length || 0,
        pt: catalog.pt?.songs?.length || 0,
        phira: catalog.phira?.songs?.length || 0,
    };
}

export async function fetchPZCatalog(
    onProgress?: (stage: string, done: number, total: number) => void
): Promise<any[]> {
    const songs: any[] = [];
    let page = 1;
    let total = 0;
    while (page <= 100) {
        const res = await phizoneApi.getAllSongsAndChartsAsv1(page);
        if (!res) throw new Error("PZ catalog request failed");
        total = res.total || total;
        const pages = Math.max(1, Math.ceil(total / 32));
        for (const song of res.results as any[]) {
            song.charts = [];
            songs.push(song);
        }
        onProgress?.("PZ", page, pages);
        if (!res.hasNext) break;
        page++;
    }
    return songs;
}

export async function fetchPTCatalog(
    onProgress?: (stage: string, done: number, total: number) => void
): Promise<any[]> {
    const chaptersRes = await fetch("https://ptc.realtvop.top/chapters.json");
    if (!chaptersRes.ok) throw new Error(`PT chapters failed: ${chaptersRes.status}`);
    const chapters = await chaptersRes.json();
    const urls: string[] = [];
    for (const chapter of chapters || []) {
        for (const url of chapter.songsListUrls || []) {
            if (!urls.includes(url)) urls.push(url);
        }
    }
    const songs: any[] = [];
    const seen = new Set<string>();
    let done = 0;
    for (const url of urls) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`PT songs failed: ${res.status}`);
        const data = await res.json();
        const list = Array.isArray(data) ? data : data.results || [];
        for (const song of list) {
            const key = String(song.id ?? song.name);
            if (seen.has(key)) continue;
            seen.add(key);
            songs.push(song);
        }
        done++;
        onProgress?.("PT", done, urls.length);
    }
    return songs;
}

export async function fetchPhiraCatalog(
    onProgress?: (stage: string, done: number, total: number) => void
): Promise<any[]> {
    const first = await fetchPhiraCharts({ page: 1 });
    const pages = Math.max(1, Math.ceil(first.count / first.perPage));
    const songs: any[] = first.results.map(phiraChartToSong);
    let done = 1;
    onProgress?.("Phira", done, pages);
    const queue: number[] = [];
    for (let page = 2; page <= pages; page++) queue.push(page);
    const worker = async () => {
        while (queue.length) {
            const page = queue.shift() as number;
            const res = await fetchPhiraCharts({ page });
            for (const chart of res.results) songs.push(phiraChartToSong(chart));
            done++;
            onProgress?.("Phira", done, pages);
            await new Promise(resolve => setTimeout(resolve, 80));
        }
    };
    await Promise.all([worker(), worker(), worker()]);
    return songs;
}

export async function syncCatalog(
    onProgress?: (stage: string, done: number, total: number) => void
): Promise<{ data: CatalogData; errors: string[] }> {
    const old = await loadCatalog(true);
    const errors: string[] = [];
    let pz = old?.pz?.songs || [];
    let pt = old?.pt?.songs || [];
    let phira = old?.phira?.songs || [];
    try {
        pz = await fetchPZCatalog(onProgress);
    } catch (e) {
        errors.push("PZ");
        console.warn("PZ catalog sync failed", e);
    }
    try {
        pt = await fetchPTCatalog(onProgress);
    } catch (e) {
        errors.push("PT");
        console.warn("PT catalog sync failed", e);
    }
    try {
        phira = await fetchPhiraCatalog(onProgress);
    } catch (e) {
        errors.push("Phira");
        console.warn("Phira catalog sync failed", e);
    }
    if (errors.length === 3) throw new Error("All chart catalogs failed");
    const data: CatalogData = {
        updatedAt: Date.now(),
        pz: { songs: pz },
        pt: { songs: pt },
        phira: { songs: phira },
    };
    await saveCatalogData(data);
    return { data, errors };
}
