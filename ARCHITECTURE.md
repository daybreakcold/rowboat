# Rowboat Architecture

## 1. Monorepo Overview

```
rowboat/
├── apps/
│   ├── x/              Electron Desktop App (core product)
│   ├── rowboat/        Next.js Web Dashboard
│   ├── rowboatx/       Next.js AI Chat Frontend
│   ├── cli/            CLI Tool (rowboatx command)
│   ├── python-sdk/     Python SDK
│   ├── docs/           Documentation (Mintlify)
│   └── experimental/   Prototypes (chat_widget, simulation_runner, tools_webhook)
├── docker-compose.yml  MongoDB, Redis, Qdrant, Workers
└── start.sh            Docker orchestration
```

---

## 2. High-Level System Architecture

```mermaid
graph TB
    subgraph "Client Applications"
        ELECTRON["Electron Desktop App<br/>(apps/x)"]
        WEB["Web Dashboard<br/>(apps/rowboat)"]
        WEBX["AI Chat Frontend<br/>(apps/rowboatx)"]
        CLI["CLI Tool<br/>(apps/cli)"]
        PYSDK["Python SDK<br/>(apps/python-sdk)"]
    end

    subgraph "External AI Providers"
        ANTHROPIC[Anthropic]
        OPENAI[OpenAI]
        GOOGLE[Google AI]
        OPENROUTER[OpenRouter]
        OLLAMA[Ollama<br/>Local]
    end

    subgraph "External Services"
        GMAIL[Gmail API]
        GCAL[Google Calendar]
        FIREFLIES[Fireflies]
        GRANOLA[Granola]
        COMPOSIO[Composio]
        BRAVE[Brave Search]
        EXA[Exa Search]
        DEEPGRAM[Deepgram<br/>Voice]
    end

    subgraph "Infrastructure (Docker)"
        MONGO[(MongoDB)]
        REDIS[(Redis)]
        QDRANT[(Qdrant<br/>Vector DB)]
    end

    ELECTRON -->|Vercel AI SDK| ANTHROPIC & OPENAI & GOOGLE & OPENROUTER & OLLAMA
    ELECTRON -->|OAuth/REST| GMAIL & GCAL & FIREFLIES & GRANOLA
    ELECTRON -->|MCP Protocol| COMPOSIO
    ELECTRON -->|REST| BRAVE & EXA & DEEPGRAM

    WEB --> MONGO & REDIS & QDRANT
    WEB -->|AI SDK| OPENAI
    WEB -->|REST| COMPOSIO

    WEBX -->|AI SDK| ANTHROPIC & OPENAI & GOOGLE
    CLI -->|AI SDK| ANTHROPIC & OPENAI & GOOGLE & OPENROUTER & OLLAMA

    PYSDK -->|REST API| WEB
```

---

## 3. Electron App Architecture (apps/x)

### 3.1 Package Structure & Build Order

```mermaid
graph LR
    SHARED["@x/shared<br/>Types, Zod Schemas<br/>IPC Contracts"]
    CORE["@x/core<br/>Business Logic<br/>AI, OAuth, MCP"]
    PRELOAD["@x/preload<br/>contextBridge<br/>IPC Bridge"]
    RENDERER["@x/renderer<br/>React 19 UI<br/>Vite 7"]
    MAIN["rowboat (main)<br/>Electron Main Process<br/>esbuild → CJS"]

    SHARED --> CORE
    SHARED --> PRELOAD
    SHARED --> RENDERER
    SHARED --> MAIN
    CORE --> MAIN

    style SHARED fill:#4CAF50,color:#fff
    style CORE fill:#2196F3,color:#fff
    style PRELOAD fill:#FF9800,color:#fff
    style RENDERER fill:#9C27B0,color:#fff
    style MAIN fill:#F44336,color:#fff
```

**Build order:** `shared` → `core` → `preload` → `renderer` & `main`

### 3.2 Process Architecture & IPC

```mermaid
graph TB
    subgraph "Renderer Process (Sandboxed)"
        REACT["React 19 App<br/>(App.tsx)"]
        COMPONENTS["Components<br/>chat-sidebar, graph-view,<br/>settings-dialog, onboarding,<br/>markdown-editor, connectors"]
        HOOKS["Hooks<br/>useOAuth, useDebounce,<br/>useMentionDetection"]
        CONTEXTS["Contexts<br/>ThemeContext, SidebarContext,<br/>FileCardContext"]
    end

    subgraph "Preload Script"
        BRIDGE["contextBridge<br/>window.ipc {invoke, send, on}<br/>window.electronUtils"]
    end

    subgraph "Main Process"
        IPC_HANDLERS["IPC Handlers<br/>(ipc.ts)"]
        WINDOW["Window Manager<br/>(main.ts)"]
        OAUTH["OAuth Handler<br/>(oauth-handler.ts)"]
        AUTH_SERVER["Auth Server<br/>localhost:8080"]
        COMPOSIO_H["Composio Handler<br/>(composio-handler.ts)"]
        UPDATER["Auto Updater"]
    end

    subgraph "@x/core"
        DI["DI Container<br/>(Awilix)"]
    end

    REACT --> BRIDGE
    COMPONENTS --> BRIDGE
    BRIDGE -->|"ipcRenderer.invoke<br/>(type-safe, Zod validated)"| IPC_HANDLERS
    BRIDGE -->|"ipcRenderer.send"| IPC_HANDLERS
    IPC_HANDLERS -->|"ipcMain.send<br/>(events)"| BRIDGE

    IPC_HANDLERS --> DI
    WINDOW --> OAUTH
    OAUTH --> AUTH_SERVER
    WINDOW --> COMPOSIO_H
    WINDOW --> UPDATER
```

### 3.3 IPC Channel Map

```mermaid
graph LR
    subgraph "Invoke Channels (Request/Response)"
        WS["workspace:*<br/>readFile, writeFile, readdir,<br/>mkdir, rename, copy, remove"]
        RUNS["runs:*<br/>create, createMessage,<br/>authorizePermission,<br/>provideHumanInput, stop,<br/>fetch, list, delete"]
        MCP_CH["mcp:*<br/>listTools, executeTool"]
        MODELS["models:*<br/>list, test, saveConfig"]
        OAUTH_CH["oauth:*<br/>connect, disconnect,<br/>list-providers, getState"]
        COMP_CH["composio:*<br/>is-configured, set-api-key,<br/>initiate-connection, ..."]
        SCHED["agent-schedule:*<br/>getConfig, getState,<br/>updateAgent, deleteAgent"]
        SHELL["shell:*<br/>openPath, readFileBase64"]
    end

    subgraph "Send Channels (Events)"
        WS_EV["workspace:didChange"]
        RUNS_EV["runs:events"]
        SVC_EV["services:events"]
        OAUTH_EV["oauth:didConnect"]
        COMP_EV["composio:didConnect"]
    end
```

---

## 4. Core Package Architecture (packages/core)

```mermaid
graph TB
    subgraph "DI Container (Awilix)"
        direction TB
        DI_SINGLETONS["Singletons<br/>idGenerator, messageQueue,<br/>bus, runsLock, abortRegistry,<br/>agentRuntime"]
        DI_REPOS["Repositories<br/>mcpConfigRepo, modelConfigRepo,<br/>agentsRepo, runsRepo, oauthRepo,<br/>granolaConfigRepo, agentScheduleRepo"]
    end

    subgraph "Application Layer"
        ASSISTANT["Assistant<br/>(CopilotAgent)"]
        SKILLS["Skills"]
        subgraph "Skill Modules"
            S1["web-search"]
            S2["draft-emails"]
            S3["meeting-prep"]
            S4["doc-collab"]
            S5["organize-files"]
            S6["background-agents"]
            S7["mcp-integration"]
            S8["slack"]
            S9["create-presentations"]
            S10["deletion-guardrails"]
        end
        ASSISTANT --> SKILLS
        SKILLS --> S1 & S2 & S3 & S4 & S5 & S6 & S7 & S8 & S9 & S10
    end

    subgraph "Domain Services"
        WORKSPACE_SVC["Workspace<br/>File I/O, Watcher,<br/>Wiki-link Rewrite"]
        RUNS_SVC["Runs<br/>Create, Manage, Stop,<br/>Event Bus, Lock"]
        AGENTS_SVC["Agents<br/>Definition, Persistence,<br/>Runtime Orchestration"]
        MODELS_SVC["Models<br/>Provider Init,<br/>models.dev Catalog"]
        MCP_SVC["MCP<br/>Server Lifecycle,<br/>Tool List/Execute"]
        AUTH_SVC["Auth (OAuth)<br/>PKCE Flow, Token Mgmt,<br/>Provider Configs"]
        COMPOSIO_SVC["Composio<br/>API Client,<br/>Account Mgmt"]
        KNOWLEDGE_SVC["Knowledge<br/>Gmail/Calendar/Fireflies/<br/>Granola Sync"]
        GRAPH_SVC["Knowledge Graph<br/>Builder, Index,<br/>Search"]
        SCHEDULE_SVC["Agent Schedule<br/>Runner,<br/>State Tracking"]
        VERSION_SVC["Version History<br/>Git-based"]
    end

    DI_SINGLETONS --> RUNS_SVC & AGENTS_SVC
    DI_REPOS --> WORKSPACE_SVC & RUNS_SVC & AGENTS_SVC & MODELS_SVC & MCP_SVC & AUTH_SVC

    ASSISTANT --> WORKSPACE_SVC & RUNS_SVC & MCP_SVC & MODELS_SVC

    subgraph "Persistence (~/.rowboat/)"
        CONFIG["config/<br/>models.json<br/>mcp.json<br/>agents.json"]
        RUNS_DATA["runs/<br/>*.jsonl"]
        OAUTH_DATA["auth/<br/>tokens"]
        KNOWLEDGE_DATA["knowledge/<br/>*.md"]
    end

    WORKSPACE_SVC --> KNOWLEDGE_DATA
    RUNS_SVC --> RUNS_DATA
    MODELS_SVC --> CONFIG
    AUTH_SVC --> OAUTH_DATA
```

---

## 5. Knowledge Sync Pipeline

```mermaid
graph LR
    subgraph "Sources"
        GMAIL_SRC["Gmail<br/>(OAuth)"]
        CAL_SRC["Google Calendar<br/>(OAuth)"]
        FIRE_SRC["Fireflies<br/>(OAuth)"]
        GRAN_SRC["Granola<br/>(Local)"]
    end

    subgraph "Sync Services (core/knowledge)"
        SYNC_GMAIL["sync_gmail.ts"]
        SYNC_CAL["sync_calendar.ts"]
        SYNC_FIRE["sync_fireflies.ts"]
        SYNC_GRAN["granola/sync.ts"]
    end

    subgraph "Processing"
        NOTE_CREATE["Note Creation<br/>(by importance)"]
        GRAPH_BUILD["build_graph.ts<br/>Knowledge Graph<br/>Construction"]
        INDEX["knowledge_index.ts<br/>In-Memory Index"]
        SEARCH["search.ts<br/>Knowledge Search"]
    end

    subgraph "Storage"
        VAULT["~/.rowboat/workspace/<br/>Markdown Files<br/>(Obsidian-compatible)"]
        GIT["Version History<br/>(isomorphic-git)"]
    end

    GMAIL_SRC --> SYNC_GMAIL
    CAL_SRC --> SYNC_CAL
    FIRE_SRC --> SYNC_FIRE
    GRAN_SRC --> SYNC_GRAN

    SYNC_GMAIL & SYNC_CAL & SYNC_FIRE & SYNC_GRAN --> NOTE_CREATE
    NOTE_CREATE --> VAULT
    VAULT --> GRAPH_BUILD
    GRAPH_BUILD --> INDEX
    INDEX --> SEARCH
    VAULT --> GIT
```

---

## 6. Renderer UI Component Tree

```mermaid
graph TB
    MAIN_TSX["main.tsx<br/>PostHog, ThemeProvider"]
    APP["App.tsx<br/>(138KB - Main Controller)"]

    subgraph "Layout"
        SIDEBAR["chat-sidebar.tsx<br/>Conversation List"]
        TABBAR["tab-bar.tsx<br/>Multi-tab Support"]
        SIDEBAR_CONTENT["sidebar-content.tsx<br/>File Tree"]
    end

    subgraph "Chat Interface"
        CONV["conversation.tsx<br/>Message Stream"]
        MSG["message.tsx<br/>Message Rendering"]
        PROMPT["prompt-input.tsx<br/>Rich Input (48KB)"]
        TOOL_UI["tool.tsx<br/>Tool Call Display"]
        WEBSEARCH["web-search-result.tsx"]
        PERM["permission-request.tsx"]
        ASK["ask-human-request.tsx"]
        REASON["reasoning.tsx<br/>AI Reasoning Blocks"]
        SUGGEST["suggestions.tsx"]
    end

    subgraph "Knowledge & Files"
        GRAPH["graph-view.tsx<br/>Knowledge Graph Viz"]
        MD_EDITOR["markdown-editor.tsx<br/>Tiptap Editor"]
        VERSION["version-history-panel.tsx"]
        SEARCH_UI["search-dialog.tsx"]
    end

    subgraph "Settings & Config"
        SETTINGS["settings-dialog.tsx"]
        ONBOARD["onboarding-modal.tsx"]
        CONNECTORS["connectors-popover.tsx<br/>OAuth Connections"]
    end

    MAIN_TSX --> APP
    APP --> SIDEBAR & TABBAR & SIDEBAR_CONTENT
    APP --> CONV
    CONV --> MSG & TOOL_UI & WEBSEARCH & PERM & ASK & REASON
    APP --> PROMPT & SUGGEST
    APP --> GRAPH & MD_EDITOR & VERSION & SEARCH_UI
    APP --> SETTINGS & ONBOARD & CONNECTORS
```

---

## 7. Web Dashboard Architecture (apps/rowboat)

```mermaid
graph TB
    subgraph "Next.js App Router"
        API["API Routes<br/>/api/v1/[projectId]/chat<br/>/api/composio/*<br/>/api/twilio/*<br/>/api/uploads/*"]
        PAGES["Pages<br/>/projects/[projectId]/*<br/>/billing, /onboarding"]
        MW["Middleware<br/>Auth0, CORS"]
    end

    subgraph "Clean Architecture"
        ENTITIES["Entities<br/>Domain Models, Errors"]
        USECASES["Application<br/>Use Cases, Services,<br/>Workers (RAG, Jobs)"]
        ADAPTERS["Interface Adapters<br/>Controllers"]
        INFRA["Infrastructure<br/>MongoDB, Redis, S3,<br/>Qdrant Repositories"]
    end

    subgraph "External"
        AUTH0["Auth0"]
        MONGO_DB["MongoDB"]
        REDIS_DB["Redis"]
        QDRANT_DB["Qdrant"]
        S3_STORE["S3"]
    end

    MW --> API & PAGES
    API --> ADAPTERS
    ADAPTERS --> USECASES
    USECASES --> ENTITIES
    USECASES --> INFRA
    INFRA --> MONGO_DB & REDIS_DB & QDRANT_DB & S3_STORE
    MW --> AUTH0
```

---

## 8. CLI Architecture (apps/cli)

```mermaid
graph TB
    BIN["bin/app.js<br/>(yargs commands)"]

    subgraph "Commands"
        RUN["rowboatx<br/>Run Agent"]
        UI["rowboatx ui<br/>Terminal UI (Ink)"]
        IMPORT["rowboatx import<br/>Import Workflow"]
        EXPORT["rowboatx export<br/>Export Workflow"]
        MODEL_CFG["rowboatx model-config<br/>Configure LLM"]
    end

    subgraph "Core Modules"
        AGENTS_M["agents/<br/>Definition, Runtime, Repo"]
        MODELS_M["models/<br/>Provider Init, Config"]
        RUNS_M["runs/<br/>State, Persistence, Lock"]
        MCP_M["mcp/<br/>Client, Schema, Config"]
        KNOWLEDGE_M["knowledge/<br/>Graph Management"]
        APP_M["application/<br/>Assistant + Skills"]
    end

    subgraph "Infrastructure"
        DI_CLI["DI Container<br/>(Awilix)"]
        TUI["TUI<br/>(Ink Components)"]
        SERVER["HTTP Server<br/>(Hono)"]
    end

    BIN --> RUN & UI & IMPORT & EXPORT & MODEL_CFG
    RUN --> AGENTS_M & MODELS_M & RUNS_M & MCP_M
    UI --> TUI & SERVER
    AGENTS_M & MODELS_M & RUNS_M & MCP_M --> DI_CLI
```

---

## 9. Data Flow Summary

```mermaid
sequenceDiagram
    participant U as User
    participant R as Renderer (React)
    participant P as Preload
    participant M as Main Process
    participant C as Core (Business Logic)
    participant AI as LLM Provider
    participant FS as ~/.rowboat/

    U->>R: Type message
    R->>P: window.ipc.invoke("runs:create", {message})
    P->>M: ipcRenderer.invoke (Zod validated)
    M->>C: runsService.create()
    C->>AI: Vercel AI SDK (streaming)
    AI-->>C: Token stream
    C->>FS: Persist run (JSONL)
    C-->>M: RunEvent stream
    M-->>P: ipcMain.send("runs:events")
    P-->>R: window.ipc.on callback
    R-->>U: Render streaming message

    Note over C,FS: Knowledge sync runs in background
    C->>FS: Gmail/Calendar/Fireflies → Markdown
    C->>C: Build knowledge graph
    C->>FS: Update index
```

---

## 10. Deployment & Build Pipeline

```mermaid
graph LR
    subgraph "Development"
        DEV["pnpm install<br/>npm run dev"]
        DEV --> VITE["Vite Dev Server<br/>:5173 (HMR)"]
        DEV --> ELECTRON_DEV["Electron<br/>(loads :5173)"]
    end

    subgraph "Production Build"
        DEPS["npm run deps<br/>shared→core→preload"]
        VITE_BUILD["vite build<br/>(renderer)"]
        ESBUILD["esbuild<br/>(main→single CJS)"]
        FORGE["Electron Forge<br/>package / make"]
        DEPS --> VITE_BUILD --> ESBUILD --> FORGE
    end

    subgraph "Artifacts"
        DMG["macOS .dmg"]
        EXE["Windows .exe"]
        DEB["Linux .deb/.rpm"]
    end

    subgraph "Docker (Web)"
        COMPOSE["docker-compose up"]
        COMPOSE --> ROWBOAT_WEB["rowboat:3000"]
        COMPOSE --> MONGO_C["MongoDB:27017"]
        COMPOSE --> REDIS_C["Redis:6379"]
        COMPOSE --> QDRANT_C["Qdrant:6333"]
        COMPOSE --> WORKERS["RAG + Jobs Workers"]
    end

    FORGE --> DMG & EXE & DEB

    subgraph "CI/CD (GitHub Actions)"
        GH1["electron-build.yml<br/>macOS arm64+x64<br/>Code signing"]
        GH2["rowboat-build.yml<br/>Docker image"]
    end
```

---

## 11. Technology Stack Matrix

| Layer | Electron App | Web Dashboard | Frontend | CLI |
|-------|-------------|---------------|----------|-----|
| **Runtime** | Electron 39 | Node.js | Node.js | Node.js |
| **Framework** | - | Next.js 15 | Next.js 15 | Yargs + Hono |
| **UI** | React 19 + Vite 7 | React 19 | React 19 | Ink (TUI) |
| **Styling** | TailwindCSS 4 + Radix | TailwindCSS + Radix | TailwindCSS + Radix | - |
| **AI SDK** | Vercel AI SDK 5.x | Vercel AI SDK 4.x | Vercel AI SDK | Vercel AI SDK 5.x |
| **LLM Providers** | All 5 | OpenAI | Multi | All 5 |
| **DB** | Filesystem (JSONL/MD) | MongoDB + Redis + Qdrant | - | Filesystem |
| **DI** | Awilix | Awilix | - | Awilix |
| **Build** | esbuild + Forge | Next.js | Next.js | tsc |
| **Package Mgr** | pnpm workspace | npm | npm | npm |
| **Type Safety** | TypeScript + Zod | TypeScript | TypeScript | TypeScript |
