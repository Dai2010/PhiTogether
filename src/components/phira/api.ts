export const PHIRA_API = "https://phira.5wyxi.com";
export const PHIRA_PAGE_SIZE = 30;

export interface PhiraChart {
    id: number;
    name: string;
    level: string;
    difficulty: number | string;
    charter: string;
    composer: string;
    illustrator: string;
    description?: string | null;
    ranked?: boolean;
    reviewed?: boolean;
    stable?: boolean;
    illustration?: string;
    preview?: string;
    file: string;
    uploader?: number;
    tags?: string[];
}

export interface PhiraChartList {
    count: number;
    results: PhiraChart[];
    perPage: number;
}

export function parsePhiraLevel(level: string, difficulty: number | string) {
    const raw = String(level || "").trim();
    const match = raw.match(/^(.*?)\s*lv\.?\s*(\d+(?:\.\d+)?)?/i);
    let levelName = (match && match[1] ? match[1] : raw).replace(/[.\s]+$/, "");
    if (!levelName) levelName = "SP";
    const numeric = Number(difficulty);
    return {
        level: levelName.trim(),
        difficulty: Number.isFinite(numeric) ? numeric : difficulty,
    };
}

export function phiraChartToSong(chart: PhiraChart) {
    const { level, difficulty } = parsePhiraLevel(chart.level, chart.difficulty);
    const songId = `phira-${chart.id}`;
    return {
        id: songId,
        name: chart.name || "",
        composer: chart.composer || "",
        illustrator: chart.illustrator || "",
        illustration: chart.illustration || "",
        song: chart.file,
        edition: null,
        bpm: null,
        duration: null,
        preview_start: "00:00:00",
        isFromPhira: true,
        charts: [
            {
                id: songId,
                level,
                difficulty,
                charter: chart.charter || "",
                chart: chart.file,
                song: songId,
                ranked: !!chart.ranked,
                isFromPhira: true,
            },
        ],
    };
}

export async function fetchPhiraCharts({
    page = 1,
    search = "",
    order = "name",
}: { page?: number; search?: string; order?: string } = {}): Promise<PhiraChartList> {
    const params = new URLSearchParams({
        page: String(page),
        pageNum: String(PHIRA_PAGE_SIZE),
        division: "regular",
        order,
    });
    if (search) params.set("search", search);
    const response = await fetch(`${PHIRA_API}/chart?${params.toString()}`);
    if (!response.ok) throw new Error(`Phira API error: ${response.status}`);
    const data = await response.json();
    return {
        count: Number(data.count) || 0,
        results: Array.isArray(data.results) ? data.results : [],
        perPage: PHIRA_PAGE_SIZE,
    };
}
