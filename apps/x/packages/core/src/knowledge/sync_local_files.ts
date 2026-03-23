import fs from 'fs';
import path from 'path';
import { WorkDir } from '../config/config.js';
import { serviceLogger } from '../services/service_logger.js';
import { limitEventItems } from './limit_event_items.js';

/**
 * Local file import service
 *
 * Monitors ~/.rowboat/local_imports/ for PDF, Word, Excel, CSV, and TXT files.
 * Parses them into Markdown and saves to ~/.rowboat/local_imports_sync/ for
 * the knowledge graph builder to process.
 */

const IMPORT_DIR = path.join(WorkDir, 'local_imports');
const SYNC_DIR = path.join(WorkDir, 'local_imports_sync');
const STATE_FILE = path.join(SYNC_DIR, 'sync_state.json');
const SYNC_INTERVAL_MS = 30 * 1000; // Check every 30 seconds

const SUPPORTED_EXTENSIONS = ['.pdf', '.docx', '.xlsx', '.xls', '.csv', '.txt'];

// --- Wake Signal for Immediate Sync Trigger ---
let wakeResolve: (() => void) | null = null;

export function triggerSync(): void {
    if (wakeResolve) {
        console.log('[LocalFiles] Triggered - waking up immediately');
        wakeResolve();
        wakeResolve = null;
    }
}

function interruptibleSleep(ms: number): Promise<void> {
    return new Promise(resolve => {
        const timeout = setTimeout(() => {
            wakeResolve = null;
            resolve();
        }, ms);
        wakeResolve = () => {
            clearTimeout(timeout);
            resolve();
        };
    });
}

// --- Dynamic imports for parsing libraries ---

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function _importDynamic(moduleName: string): Promise<any> {
    return import(moduleName);
}

// --- State Management ---

interface SyncState {
    processedFiles: Record<string, {
        mtime: string;
        outputFile: string;
    }>;
}

function loadState(): SyncState {
    if (fs.existsSync(STATE_FILE)) {
        try {
            return JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
        } catch {
            // Corrupted state file, start fresh
        }
    }
    return { processedFiles: {} };
}

function saveState(state: SyncState): void {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// --- File Discovery ---

function findImportFiles(): string[] {
    if (!fs.existsSync(IMPORT_DIR)) {
        return [];
    }

    const files: string[] = [];
    const entries = fs.readdirSync(IMPORT_DIR);

    for (const entry of entries) {
        const filePath = path.join(IMPORT_DIR, entry);

        try {
            const stat = fs.statSync(filePath);
            if (!stat.isFile()) continue;

            const ext = path.extname(entry).toLowerCase();
            if (SUPPORTED_EXTENSIONS.includes(ext)) {
                files.push(filePath);
            }
        } catch {
            continue;
        }
    }

    return files;
}

function getFilesToProcess(state: SyncState): string[] {
    const allFiles = findImportFiles();
    const newOrChanged: string[] = [];

    for (const filePath of allFiles) {
        try {
            const stat = fs.statSync(filePath);
            const mtime = stat.mtime.toISOString();
            const existing = state.processedFiles[filePath];

            if (!existing || existing.mtime !== mtime) {
                newOrChanged.push(filePath);
            }
        } catch {
            continue;
        }
    }

    return newOrChanged;
}

// --- File Parsing ---

async function parsePdf(buffer: Buffer, fileName: string): Promise<string> {
    const { PDFParse } = await _importDynamic('pdf-parse');
    const parser = new PDFParse({ data: new Uint8Array(buffer) });
    try {
        const textResult = await parser.getText();
        const infoResult = await parser.getInfo();

        const metadata: string[] = [];
        metadata.push(`**Type:** document`);
        metadata.push(`**Format:** PDF`);
        metadata.push(`**Filename:** ${fileName}`);
        if (infoResult.info?.Title) metadata.push(`**Title:** ${infoResult.info.Title}`);
        if (infoResult.info?.Author) metadata.push(`**Author:** ${infoResult.info.Author}`);
        if (textResult.total) metadata.push(`**Pages:** ${textResult.total}`);
        metadata.push(`**Imported:** ${new Date().toISOString().split('T')[0]}`);

        return `# ${infoResult.info?.Title || fileName}\n\n${metadata.join('\n')}\n\n---\n\n${textResult.text}`;
    } finally {
        await parser.destroy();
    }
}

async function parseDocx(buffer: Buffer, fileName: string): Promise<string> {
    const mammoth = (await _importDynamic('mammoth')).default;
    const result = await mammoth.extractRawText({ buffer });

    const metadata = [
        `**Type:** document`,
        `**Format:** Word (.docx)`,
        `**Filename:** ${fileName}`,
        `**Imported:** ${new Date().toISOString().split('T')[0]}`,
    ];

    return `# ${fileName.replace(/\.docx$/i, '')}\n\n${metadata.join('\n')}\n\n---\n\n${result.value}`;
}

async function parseExcel(buffer: Buffer, fileName: string, ext: string): Promise<string> {
    const XLSX = await _importDynamic('xlsx');
    const workbook = XLSX.read(buffer, { type: 'buffer' });

    const metadata = [
        `**Type:** document`,
        `**Format:** Excel (${ext})`,
        `**Filename:** ${fileName}`,
        `**Sheets:** ${workbook.SheetNames.join(', ')}`,
        `**Imported:** ${new Date().toISOString().split('T')[0]}`,
    ];

    const sheets: string[] = [];
    for (const sheetName of workbook.SheetNames) {
        const sheet = workbook.Sheets[sheetName];
        const csv = XLSX.utils.sheet_to_csv(sheet);
        if (csv.trim()) {
            sheets.push(`## Sheet: ${sheetName}\n\n\`\`\`\n${csv}\n\`\`\``);
        }
    }

    return `# ${fileName.replace(/\.(xlsx|xls)$/i, '')}\n\n${metadata.join('\n')}\n\n---\n\n${sheets.join('\n\n')}`;
}

async function parseCsv(buffer: Buffer, fileName: string): Promise<string> {
    const Papa = (await _importDynamic('papaparse')).default;
    const text = buffer.toString('utf8');
    const parsed = Papa.parse(text, { header: true, skipEmptyLines: true });

    const metadata = [
        `**Type:** document`,
        `**Format:** CSV`,
        `**Filename:** ${fileName}`,
        `**Rows:** ${parsed.data.length}`,
        `**Columns:** ${(parsed.meta.fields || []).join(', ')}`,
        `**Imported:** ${new Date().toISOString().split('T')[0]}`,
    ];

    return `# ${fileName.replace(/\.csv$/i, '')}\n\n${metadata.join('\n')}\n\n---\n\n\`\`\`\n${text}\n\`\`\``;
}

function parseTxt(buffer: Buffer, fileName: string): string {
    const text = buffer.toString('utf8');

    const metadata = [
        `**Type:** document`,
        `**Format:** Plain Text`,
        `**Filename:** ${fileName}`,
        `**Imported:** ${new Date().toISOString().split('T')[0]}`,
    ];

    return `# ${fileName.replace(/\.txt$/i, '')}\n\n${metadata.join('\n')}\n\n---\n\n${text}`;
}

async function parseFile(filePath: string): Promise<string> {
    const buffer = fs.readFileSync(filePath);
    const fileName = path.basename(filePath);
    const ext = path.extname(filePath).toLowerCase();

    switch (ext) {
        case '.pdf':
            return parsePdf(buffer, fileName);
        case '.docx':
            return parseDocx(buffer, fileName);
        case '.xlsx':
        case '.xls':
            return parseExcel(buffer, fileName, ext);
        case '.csv':
            return parseCsv(buffer, fileName);
        case '.txt':
            return parseTxt(buffer, fileName);
        default:
            throw new Error(`Unsupported file type: ${ext}`);
    }
}

// --- Sync Logic ---

function cleanFilename(name: string): string {
    return name.replace(/[\\/*?:"<>|]/g, '').substring(0, 100).trim();
}

async function syncFiles(): Promise<void> {
    const state = loadState();
    const filesToProcess = getFilesToProcess(state);

    if (filesToProcess.length === 0) {
        return;
    }

    console.log(`[LocalFiles] Found ${filesToProcess.length} new/changed file(s) to import`);

    // Ensure output directory exists
    if (!fs.existsSync(SYNC_DIR)) {
        fs.mkdirSync(SYNC_DIR, { recursive: true });
    }

    const run = await serviceLogger.startRun({
        service: 'local_files',
        message: `Importing ${filesToProcess.length} local file(s)`,
        trigger: 'timer',
    });

    const relativeFiles = filesToProcess.map(f => path.relative(WorkDir, f));
    const limitedFiles = limitEventItems(relativeFiles);
    await serviceLogger.log({
        type: 'changes_identified',
        service: run.service,
        runId: run.runId,
        level: 'info',
        message: `Found ${filesToProcess.length} new/changed file(s)`,
        counts: { files: filesToProcess.length },
        items: limitedFiles.items,
        truncated: limitedFiles.truncated,
    });

    let successCount = 0;
    let errorCount = 0;

    for (const filePath of filesToProcess) {
        const fileName = path.basename(filePath);

        try {
            console.log(`[LocalFiles] Parsing: ${fileName}`);
            const markdown = await parseFile(filePath);

            // Write the markdown output
            const baseName = path.basename(filePath, path.extname(filePath));
            const outputName = `${cleanFilename(baseName)}.md`;
            const outputPath = path.join(SYNC_DIR, outputName);

            fs.writeFileSync(outputPath, markdown, 'utf-8');

            // Update state
            const stat = fs.statSync(filePath);
            state.processedFiles[filePath] = {
                mtime: stat.mtime.toISOString(),
                outputFile: outputName,
            };

            successCount++;
            console.log(`[LocalFiles] Imported: ${fileName} → ${outputName}`);
        } catch (error) {
            errorCount++;
            console.error(`[LocalFiles] Error parsing ${fileName}:`, error);
            await serviceLogger.log({
                type: 'error',
                service: run.service,
                runId: run.runId,
                level: 'error',
                message: `Failed to parse ${fileName}`,
                error: error instanceof Error ? error.message : String(error),
                context: { fileName },
            });
        }
    }

    saveState(state);

    await serviceLogger.log({
        type: 'run_complete',
        service: run.service,
        runId: run.runId,
        level: errorCount > 0 ? 'error' : 'info',
        message: `Import complete: ${successCount} succeeded, ${errorCount} failed`,
        durationMs: Date.now() - run.startedAt,
        outcome: errorCount > 0 ? 'error' : 'ok',
        summary: {
            imported: successCount,
            errors: errorCount,
        },
    });
}

// --- Main Entry Point ---

export async function init(): Promise<void> {
    console.log('[LocalFiles] Starting Local File Import Service...');
    console.log(`[LocalFiles] Monitoring: ${IMPORT_DIR}`);
    console.log(`[LocalFiles] Output: ${SYNC_DIR}`);
    console.log(`[LocalFiles] Supported formats: ${SUPPORTED_EXTENSIONS.join(', ')}`);
    console.log(`[LocalFiles] Will check every ${SYNC_INTERVAL_MS / 1000} seconds`);

    // Ensure import directory exists so users know where to put files
    if (!fs.existsSync(IMPORT_DIR)) {
        fs.mkdirSync(IMPORT_DIR, { recursive: true });
        console.log(`[LocalFiles] Created import directory: ${IMPORT_DIR}`);
    }

    // Initial sync
    try {
        await syncFiles();
    } catch (error) {
        console.error('[LocalFiles] Error in initial sync:', error);
    }

    // Polling loop
    while (true) {
        await interruptibleSleep(SYNC_INTERVAL_MS);

        try {
            await syncFiles();
        } catch (error) {
            console.error('[LocalFiles] Error in sync loop:', error);
        }
    }
}
