import openDB from "./openDB";
import { SongMeta, ChartMeta } from "@utils/types/SongAndChartMeta";
import PhiZoneAPI, { PhiZoneAPI as api, PZApiResponse } from "@community/phizone/api";
import ObjectStores from "./ObjectStores";
import { renderPZApiFromCache } from "@components/cacheutils";
import md5 from "md5";

export enum ChartSource {
    Unknown,
    Local,
    PhiZone,
    PhiTogether,
    Phira,
}
export interface CachedSong {
    id: string | number;
    name: string;
    composer: string;
    illustrator: string;
    from: ChartSource;
    edition?: string | null;
    bpm?: number | null;
    duration?: string | null;
    preview_start?: string | null;
    preview_end?: string | null;
    previewStart?: string | null;
    previewEnd?: string | null;
    songFile: Blob;
    illustrationFile: Blob;
    charts?: ChartMeta<Blob>[];
    origin: SongMeta;
}
export interface CachedChart {
    id: string | number;
    level: string;
    difficulty: number;
    from: ChartSource;
    charter: string;
    notes?: number | null;
    song: string | number;
    chartFile: Blob;
    assetsFile?: ChartAsset[];
    parsedChart?: any; // I have to make it anyscript :(
    md5: string;
    origin: ChartMeta;
}
export interface ChartAsset {
    id: string;
    type: number;
    name: string;
    file: Blob;
}

function parseCustomServerChartId(id: string | number): string | number {
    if (!id) return "";
    if (typeof id === "number") return id;
    if (id.includes("|$|")) id = id.split("|$|")[1];
    return id;
}
function getNoCacheURL(url: string): string {
    if (url.includes("?")) url += "&nocache=nocache";
    else url += "?nocache=nocache";
    return url;
}
function toURLString(arg: string | Response | URL): string {
    let url: string;
    if (arg instanceof Response) url = arg.url;
    else if (arg instanceof URL) url = arg.toString();
    else url = arg;
    return url;
}
async function getExistenceInCache(
    arg: string | Response | URL
): Promise<[Cache, Response | undefined]> {
    const url = toURLString(arg);
    const cache = await window.caches.open("PTv0-Charts");
    return [cache, await cache.match(url, { ignoreSearch: true, ignoreVary: true })];
}
async function deleteInCacheIfCached(arg: string | Response | URL) {
    getExistenceInCache(arg).then(e => {
        if (e[1]) {
            e[0].delete(e[1].url);
        }
    });
}
function deepClone(d: any): any {
    return JSON.parse(JSON.stringify(d));
}

const phiraZipCache = new Map<string, Promise<any>>();
const phiraAudioExts = ["mp3", "ogg", "wav", "aac", "m4a", "flac", "opus"];
const phiraImageExts = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"];
const phiraMimeTypes: Record<string, string> = {
    mp3: "audio/mpeg",
    ogg: "audio/ogg",
    wav: "audio/wav",
    aac: "audio/aac",
    m4a: "audio/mp4",
    flac: "audio/flac",
    opus: "audio/ogg",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    bmp: "image/bmp",
    svg: "image/svg+xml",
};

function getFileExt(name: string): string {
    const match = name.match(/\.([^.]+)$/);
    return match ? match[1].toLowerCase() : "";
}
function parsePhiraInfo(text: string): Record<string, string> {
    const info: Record<string, string> = {};
    for (const line of text.split(/\r?\n/)) {
        const match = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
        if (!match) continue;
        let value = match[2].trim();
        if (!value || value === "null") continue;
        if (
            (value.startsWith("'") && value.endsWith("'")) ||
            (value.startsWith('"') && value.endsWith('"'))
        )
            value = value.slice(1, -1);
        info[match[1]] = value;
    }
    return info;
}
function getPhiraZipUrl(meta: any): string {
    return (meta && ((meta.origin && meta.origin.song) || meta.song)) || "";
}
async function fetchPhiraPackageBuffer(url: string, signal?: AbortSignal): Promise<ArrayBuffer> {
    const capacitor = (window as any).Capacitor;
    if (
        capacitor &&
        typeof capacitor.isNativePlatform === "function" &&
        capacitor.isNativePlatform() &&
        capacitor.Plugins &&
        capacitor.Plugins.CapacitorHttp
    ) {
        const res = await capacitor.Plugins.CapacitorHttp.get({
            url,
            responseType: "blob",
        });
        if (!res || res.status < 200 || res.status >= 300)
            throw new Error(`Phira package request failed: ${res && res.status}`);
        const binary = atob(String(res.data || ""));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes.buffer;
    }
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`Phira package request failed: ${response.status}`);
    return await response.arrayBuffer();
}
async function loadPhiraZip(url: string, signal?: AbortSignal) {
    if (phiraZipCache.has(url)) return phiraZipCache.get(url);
    const promise = (async () => {
        const JSZip = (window as any).JSZip;
        if (!JSZip) throw new Error("JSZip is not loaded");
        return await JSZip.loadAsync(await fetchPhiraPackageBuffer(url, signal));
    })();
    phiraZipCache.set(url, promise);
    promise.catch(() => phiraZipCache.delete(url));
    if (phiraZipCache.size > 4) {
        const oldest = phiraZipCache.keys().next().value;
        if (oldest) phiraZipCache.delete(oldest);
    }
    return promise;
}
interface PhiraPackage {
    chartText: string;
    chartFile: Blob;
    songFile: Blob;
    illustrationFile: Blob;
    info: Record<string, string>;
}
async function extractPhiraPackage(zip: any): Promise<PhiraPackage> {
    const entries: any[] = Object.values(zip.files).filter(
        (file: any) => !file.dir && !/(^|\/)(__MACOSX|\._)/.test(file.name)
    );
    const baseName = (name: string) => name.split("/").pop() || name;
    const infoEntry = entries.find((file: any) =>
        /^info\.(yml|yaml|txt)$/i.test(baseName(file.name))
    );
    const info: Record<string, string> = infoEntry
        ? parsePhiraInfo(await infoEntry.async("string"))
        : {};
    const findByName = (name?: string) => {
        if (!name) return null;
        const target = baseName(name);
        return (
            entries.find((file: any) => file.name === name) ||
            entries.find((file: any) => baseName(file.name) === target) ||
            null
        );
    };
    const findByExts = (exts: string[]) =>
        entries.filter((file: any) => exts.includes(getFileExt(baseName(file.name))));

    let chartEntry = findByName(info.chart);
    let chartText = chartEntry ? await chartEntry.async("string") : "";
    if (!chartEntry) {
        let fallback: any = null;
        let fallbackText = "";
        for (const entry of entries.filter(
            (file: any) =>
                getFileExt(baseName(file.name)) === "json" &&
                !/^info\./i.test(baseName(file.name))
        )) {
            const text = await entry.async("string");
            try {
                const parsed = JSON.parse(text);
                if (
                    parsed &&
                    (parsed.META || parsed.judgeLineList || parsed.formatVersion !== undefined)
                ) {
                    chartEntry = entry;
                    chartText = text;
                    break;
                }
            } catch {
                // not a chart json
            }
            if (!fallback || text.length > fallbackText.length) {
                fallback = entry;
                fallbackText = text;
            }
        }
        if (!chartEntry) {
            chartEntry = fallback;
            chartText = fallbackText;
        }
    }
    if (!chartEntry) throw new Error("Phira 谱面包中未找到谱面文件");
    const audioEntry = findByName(info.music) || findByExts(phiraAudioExts)[0];
    const imageEntry = findByName(info.illustration) || findByExts(phiraImageExts)[0];
    if (!audioEntry) throw new Error("Phira 谱面包中未找到音频文件");
    if (!imageEntry) throw new Error("Phira 谱面包中未找到曲绘文件");
    const toBlob = async (entry: any) => {
        const type = phiraMimeTypes[getFileExt(baseName(entry.name))] || "";
        const buffer = await entry.async("arraybuffer");
        return new Blob([buffer], type ? { type } : undefined);
    };
    return {
        chartText,
        chartFile: new Blob([chartText], { type: "application/json" }),
        songFile: await toBlob(audioEntry),
        illustrationFile: await toBlob(imageEntry),
        info,
    };
}
async function ensurePhiraCached(
    songMeta: SongMeta | undefined,
    chartMeta?: ChartMeta,
    signal?: AbortSignal
): Promise<void> {
    if (!songMeta) throw new Error("Phira song metadata is missing");
    const chart = chartMeta || (songMeta.charts && songMeta.charts[0]);
    const cachedSong = await getCachedSong(songMeta.id).catch(() => null);
    const cachedChart = chart ? await getCachedChart(chart.id).catch(() => null) : null;
    const needSong = !cachedSong;
    const needChart = !!chart && !cachedChart;
    if (!needSong && !needChart) return;
    const zipUrl = getPhiraZipUrl(songMeta) || (chart ? (chart.chart as string) : "");
    const zip = await loadPhiraZip(zipUrl, signal);
    const pkg = await extractPhiraPackage(zip);
    if (needSong) {
        await saveCachedSong({
            id: parseCustomServerChartId(songMeta.id),
            name: songMeta.name,
            composer: songMeta.composer,
            illustrator: songMeta.illustrator || pkg.info.illustrator || songMeta.composer,
            from: ChartSource.Phira,
            songFile: pkg.songFile,
            illustrationFile: pkg.illustrationFile,
            origin: deepClone(songMeta),
        });
    }
    if (chart && needChart) {
        await saveCachedChart({
            id: parseCustomServerChartId(chart.id),
            level: chart.level,
            difficulty: chart.difficulty,
            from: ChartSource.Phira,
            charter: chart.charter,
            notes: chart.notes,
            song: parseCustomServerChartId(songMeta.id),
            chartFile: pkg.chartFile,
            md5: md5(pkg.chartText),
            origin: deepClone(chart),
        });
    }
}

async function haveSong(songId: string) {
    const allCharts = await getAllChartsKeys(ObjectStores.Song);
    return !!allCharts.includes(songId);
}

async function downloadSong(
    songInfo: SongMeta,
    songFile?: Blob,
    illustrationFile?: Blob
): Promise<CachedSong> {
    let illustrator = songInfo.illustrator || songInfo.composer;
    if (songInfo.isFromPhira && !songFile) {
        const zip = await loadPhiraZip(getPhiraZipUrl(songInfo));
        const pkg = await extractPhiraPackage(zip);
        songFile = pkg.songFile;
        illustrationFile = pkg.illustrationFile;
        illustrator = songInfo.illustrator || pkg.info.illustrator || songInfo.composer;
    }
    return {
        id: parseCustomServerChartId(songInfo.id),
        name: songInfo.name,
        composer: songInfo.composer,
        illustrator,
        from: songInfo.isFromPhiZone
            ? ChartSource.PhiZone
            : songInfo.isFromPhira
              ? ChartSource.Phira
              : songInfo.isFromURL
                ? ChartSource.Unknown
                : ChartSource.PhiTogether,
        songFile: songFile || (await fetch(getNoCacheURL(songInfo.song)).then(f => f.blob())),
        illustrationFile:
            illustrationFile ||
            (await fetch(getNoCacheURL(songInfo.illustration)).then(f => f.blob())),
        origin: deepClone(songInfo),
    };
}
async function downloadChart(
    chartInfo: ChartMeta,
    chartFile?: Response | Blob,
    noSongCallback?: Function
): Promise<CachedChart> {
    const songId = parseCustomServerChartId(
        chartInfo.for || (typeof chartInfo.song === "object" ? chartInfo.song.id : chartInfo.song)
    );

    if (await haveSong(songId as string))
        if (noSongCallback)
            try {
                await noSongCallback();
            } catch (e) {
                console.error(e);
            }
        else if (typeof chartInfo.song === "object")
            await downloadSong(chartInfo.song)
                .then(s => saveCachedSong(s))
                .catch(e => console.error(e));
        else console.log(GetChartFilesError.SongNotFound);

    const source = chartInfo.isFromPhiZone
        ? ChartSource.PhiZone
        : chartInfo.isFromPhira
          ? ChartSource.Phira
          : chartInfo.isFromURL
            ? ChartSource.Unknown
            : ChartSource.PhiTogether;
    const chartBlob: Blob = chartFile
        ? chartFile instanceof Blob
            ? chartFile
            : await chartFile.blob()
        : await fetch(getNoCacheURL(chartInfo.chart)).then(f => f.blob());
    const assetsFile =
        source === ChartSource.PhiZone
            ? await PhiZoneAPI.getChartAssets(chartInfo.id as string)
            : source === ChartSource.PhiTogether && chartInfo.assets
              ? [
                    {
                        id: "0",
                        type: -1,
                        name: "assets.zip",
                        file: await (await fetch(chartInfo.assets)).blob(),
                    },
                ]
              : undefined;

    return {
        id: parseCustomServerChartId(chartInfo.id),
        level: chartInfo.level,
        difficulty: chartInfo.difficulty,
        from: source,
        charter: chartInfo.charter,
        notes: chartInfo.notes,
        song: songId,
        chartFile: chartBlob,
        assetsFile,
        // @ts-ignore
        md5: md5(await new Response(chartBlob).text()),
        origin: deepClone(chartInfo),
    };
}

function deleteCachedSongOrChart(
    id: string | number | null,
    name: string
): Promise<boolean> | null {
    if (id === null) return null;
    return new Promise((res, rej) => {
        openDB()
            .then(db => {
                const objStore = db.transaction([name], "readwrite").objectStore(name);
                const getReq = objStore.delete(id);
                getReq.onsuccess = e => res(true);
                getReq.onerror = e => rej(e);
            })
            .catch(e => rej(e));
    });
}
function deleteCachedSong(id: string | number | null): Promise<boolean> | null {
    return deleteCachedSongOrChart(id, ObjectStores.Song);
}
function deleteCachedChart(id: string | number | null): Promise<boolean> | null {
    return deleteCachedSongOrChart(id, ObjectStores.Chart);
}

function getCachedChart(id: string | number | null): Promise<CachedChart> | null {
    return new Promise((res, rej) => {
        if (id === null) return null;
        id = parseCustomServerChartId(id);
        openDB()
            .then(db => {
                const objStore = db
                    .transaction([ObjectStores.Chart])
                    .objectStore(ObjectStores.Chart);
                const getReq = objStore.get(id as string | number);
                getReq.onsuccess = e => {
                    const result = getReq.result;
                    if (result) res(result);
                    else rej(e);
                };
                getReq.onerror = e => rej(e);
            })
            .catch(e => rej(e));
    });
}
function getCachedSong(id: string | number | null): Promise<CachedSong> {
    return new Promise((res, rej) => {
        if (id === null) return rej(GetChartFilesError.SongIDNotFound);
        id = parseCustomServerChartId(id);
        openDB()
            .then(db => {
                const objStore = db.transaction([ObjectStores.Song]).objectStore(ObjectStores.Song);
                const getReq = objStore.get(id as string | number);
                getReq.onsuccess = e => {
                    const result = getReq.result;
                    if (result) res(result);
                    else rej(e);
                };
                getReq.onerror = e => rej(e);
            })
            .catch(e => rej(e));
    });
}

function saveCachedSong(cachedSong: CachedSong): Promise<boolean | any> {
    return new Promise((res, rej) => {
        openDB()
            .then(db => {
                const objStore = db
                    .transaction([ObjectStores.Song], "readwrite")
                    .objectStore(ObjectStores.Song);
                const getReq = objStore.get(cachedSong.id);
                getReq.onsuccess = e => {
                    if (getReq.result) objStore.put(cachedSong);
                    else objStore.add(cachedSong);
                    res(true);
                };
                getReq.onerror = e => rej(e);
            })
            .catch(e => rej(e));
    });
}
function saveCachedChart(cachedChart: CachedChart): Promise<boolean | any> {
    return new Promise((res, rej) => {
        openDB()
            .then(db => {
                const objStore = db
                    .transaction([ObjectStores.Chart], "readwrite")
                    .objectStore(ObjectStores.Chart);
                const getReq = objStore.get(cachedChart.id);
                getReq.onsuccess = e => {
                    if (getReq.result) objStore.put(cachedChart);
                    else objStore.add(cachedChart);
                    res(true);
                };
                getReq.onerror = e => rej(e);
            })
            .catch(e => rej(e));
    });
}

function getSongsIllustrationAsB64(songid: string | number): Promise<string> {
    return new Promise(res => {
        getCachedSong(songid)
            .then(song => {
                const illustration = song.illustrationFile;
                if (!illustration) return res("");

                const reader = new FileReader();
                reader.onload = e => res((e.target as FileReader).result as string);
                reader.readAsDataURL(illustration);
            })
            .catch(e => console.log(e));
    });
}
enum GetChartFilesError {
    Uncaught = "Uncaught Error",
    ChartNotFound = "Chart Not Found",
    SongIDNotFound = "Song ID Not Found",
    SongNotFound = "Song Not Found",
}
function checkLocalChart(chartid: string | number): Promise<Boolean> {
    return new Promise(res => {
        (getCachedChart(chartid) as Promise<CachedChart>)
            .then(e => {
                res(true);
            })
            .catch(e => res(false));
    });
}
function getChartsFiles(
    chartid: string | number,
    songid?: string | number
): Promise<[Blob, Blob, Blob, ChartAsset[] | null]> {
    return new Promise((res, rej) => {
        (getCachedChart(chartid) as Promise<CachedChart>)
            .then(async chart => {
                songid = parseCustomServerChartId(chart.song || (songid as string | number));
                if (!songid) return rej(GetChartFilesError.SongIDNotFound);

                const songMeta = await getCachedSong(songid)
                    .then(song => song)
                    .catch(e => rej(GetChartFilesError.SongNotFound));
                if (!songMeta) return rej(GetChartFilesError.SongNotFound);

                const { songFile, illustrationFile } = songMeta;
                const { chartFile } = chart;
                if (!songFile || !illustrationFile || !chartFile)
                    return rej(GetChartFilesError.Uncaught);
                res([songFile, illustrationFile, chartFile, chart.assetsFile || null]);
            })
            .catch(e => rej(GetChartFilesError.ChartNotFound));
    });
}
function getChartsFilesByMeta(
    chartMeta: ChartMeta,
    songMeta?: SongMeta
): Promise<[Blob, Blob, Blob, ChartAsset[] | null] | null> {
    if ((chartMeta as any).isFromPhira || (songMeta && (songMeta as any).isFromPhira)) {
        return new Promise((res, rej) => {
            const sm =
                songMeta ||
                (typeof chartMeta.song === "object" ? (chartMeta.song as SongMeta) : undefined);
            ensurePhiraCached(sm, chartMeta)
                .then(() => getChartsFiles(parseCustomServerChartId(chartMeta.id)))
                .then(files => res(files))
                .catch(e => rej(e));
        });
    }
    return new Promise((res, rej) => {
        if (!songMeta)
            if (chartMeta.song instanceof Object) songMeta = chartMeta.song;
            else return rej(null);
        getChartsFiles(parseCustomServerChartId(chartMeta.id))
            .then(chartFiles => {
                if (chartFiles) return res(chartFiles);
            })
            .catch(e => {
                if (e === GetChartFilesError.SongNotFound) downloadThisSong();
                else if (e === GetChartFilesError.ChartNotFound) downloadThisChart();
                else rej(e);

                function downloadThisSong() {
                    downloadSong(songMeta as SongMeta)
                        .then(s => saveCachedSong(s))
                        .then(() => getChartsFiles(parseCustomServerChartId(chartMeta.id)))
                        .then(async f => {
                            res(f);
                            deleteInCacheIfCached((songMeta as SongMeta).song);
                            deleteInCacheIfCached((songMeta as SongMeta).illustration);
                        })
                        .catch(e => {
                            if (e === GetChartFilesError.ChartNotFound) downloadThisChart();
                            else rej(GetChartFilesError.SongNotFound);
                        });
                }
                function downloadThisChart() {
                    downloadChart(
                        chartMeta /* , undefined, async () => await downloadSong(songMeta as SongMeta).then(s => saveCachedSong(s)) */
                    )
                        .then(c => saveCachedChart(c))
                        .then(() => getChartsFiles(parseCustomServerChartId(chartMeta.id)))
                        .then(f => {
                            res(f);
                            deleteInCacheIfCached(chartMeta.chart);
                        })
                        .catch(e => {
                            if (e === GetChartFilesError.SongNotFound) downloadThisSong();
                            else rej(GetChartFilesError.ChartNotFound);
                        });
                }
            });
    });
}
function blobs2responses(blobs: Blob[]): Response[] {
    const responses: Response[] = [];
    for (const b of blobs) responses.push(new Response(b));
    return responses;
}

function cachedChart2Meta(cachedChart: CachedChart): ChartMeta<string | number> {
    return {
        id: cachedChart.id,
        level: cachedChart.level,
        difficulty: cachedChart.difficulty,
        chart: `/PTVirtual/db/chart/${cachedChart.id}`,
        charter: cachedChart.charter,
        song: cachedChart.song,
        assetsNum: cachedChart.assetsFile ? cachedChart.assetsFile.length : 0,
        isFromPhiZone: cachedChart.from === ChartSource.PhiZone,
        isFromURL: cachedChart.from === ChartSource.Unknown,
        isFromPhira: cachedChart.from === ChartSource.Phira,
        origin: cachedChart.origin,
    };
}
function cachedSong2Meta(cachedSong: CachedSong): SongMeta {
    return {
        id: cachedSong.id,
        name: cachedSong.name,
        composer: cachedSong.composer,
        illustrator: cachedSong.illustrator,
        song: `/PTVirtual/db/song/${cachedSong.id}`,
        illustration: `/PTVirtual/db/illustration/${cachedSong.id}`,
        //@ts-ignore
        charts: cachedSong.charts,
        isFromPhiZone: cachedSong.from === ChartSource.PhiZone,
        isFromURL: cachedSong.from === ChartSource.Unknown,
        isFromPhira: cachedSong.from === ChartSource.Phira,
        origin: cachedSong.origin,
    };
}

function getAllCharts(dbName: string = ObjectStores.Chart): Promise<CachedChart[]> {
    return new Promise((res, rej) => {
        openDB()
            .then(db => {
                const objStore = db.transaction([dbName]).objectStore(dbName);
                objStore.getAll().onsuccess = e => {
                    res((e.target as IDBRequest).result);
                };
            })
            .catch(e => rej(e));
    });
}
function getAllSongs(dbName: string = ObjectStores.Song): Promise<CachedSong[]> {
    return new Promise((res, rej) => {
        openDB()
            .then(db => {
                const objStore = db.transaction([dbName]).objectStore(dbName);
                objStore.getAll().onsuccess = e => {
                    res((e.target as IDBRequest).result);
                };
            })
            .catch(e => rej(e));
    });
}
function getAllChartsKeys(dbName: string = ObjectStores.Chart): Promise<string[]> {
    return new Promise((res, rej) => {
        openDB()
            .then(db => {
                const objStore = db.transaction([dbName]).objectStore(dbName);
                objStore.getAllKeys().onsuccess = e => {
                    res((e.target as IDBRequest).result);
                };
            })
            .catch(e => rej(e));
    });
}
async function renderPZApi(): Promise<PZApiResponse<SongMeta[]>> {
    const result: PZApiResponse<SongMeta[]> = {
        total: null,
        perPage: null,
        hasPrevious: null,
        hasNext: null,
        results: [],
    };

    const songsInCache = (await renderPZApiFromCache()) as unknown as SongMeta[];

    if (!window.indexedDB) {
        result.results = songsInCache;
        return result;
    }

    const allCharts: CachedChart[] = await getAllCharts();

    const songs: {} = {};
    for (const chart of allCharts) {
        if (!chart || !chart.song) continue;
        if (!songs[chart.song]) {
            const cachedSong = await getCachedSong(chart.song).catch(e => null);
            if (!cachedSong) continue;
            songs[chart.song] = cachedSong;
            songs[chart.song].charts = [];
        }
        songs[chart.song].charts.push(cachedChart2Meta(chart));
    }
    for (const i in songs) result.results.push(cachedSong2Meta(songs[i]));
    for (const i in songsInCache) result.results.push(songsInCache[i]);
    result.total = result.results.length;

    return result;
}

async function renderCacheList(): Promise<SongMeta[]> {
    const result: SongMeta[] = [];
    const allCharts: CachedChart[] = await getAllCharts();
    const allSongs: CachedSong[] = await getAllSongs();

    const songs: {} = {};
    for (const chart of allCharts) {
        if (!chart) continue;
        if (!songs[chart.song]) {
            const cachedSong = await getCachedSong(chart.song).catch(e => null);
            if (!cachedSong) {
                songs[chart.song] = { charts: [] };
            } else {
                songs[chart.song] = cachedSong;
                songs[chart.song].charts = [];
            }
        }
        songs[chart.song].charts.push(cachedChart2Meta(chart));
    }
    for (const song of allSongs) {
        if (!song) continue;
        if (!songs[song.id]) {
            song.charts = [];
            songs[song.id] = song;
        }
    }
    for (const i in songs) result.push(cachedSong2Meta(songs[i]));

    return result;
}

async function getSongFile(meta: SongMeta, init?: RequestInit): Promise<Response> {
    const cachedSongFile = await getCachedSong(meta.id)
        .then(s => new Response(s.songFile))
        .catch(e => null);
    if (cachedSongFile) return cachedSongFile;
    if ((meta as any).isFromPhira) {
        const chart = meta.charts && meta.charts[0];
        if (chart) {
            await ensurePhiraCached(meta, chart, init?.signal || undefined);
            const cachedSong = await getCachedSong(meta.id).catch(() => null);
            if (cachedSong && cachedSong.songFile) return new Response(cachedSong.songFile);
        }
        const zip = await loadPhiraZip(getPhiraZipUrl(meta), init?.signal || undefined);
        const pkg = await extractPhiraPackage(zip);
        return new Response(pkg.songFile);
    }
    return fetch(meta.song, init);
}

export {
    downloadChart,
    downloadSong,
    getCachedChart,
    getCachedSong,
    getSongFile,
    saveCachedChart,
    saveCachedSong,
    renderPZApi,
    getSongsIllustrationAsB64,
    getChartsFiles,
    getChartsFilesByMeta,
    deleteCachedChart,
    deleteCachedSong,
    blobs2responses,
    haveSong,
    checkLocalChart,
    renderCacheList,
};

// todo: renderpzapi loadchart loadpreview...
