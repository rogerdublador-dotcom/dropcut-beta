# DropCut — Event, Live Show & Aftermovie Studio (Premiere Pro)

Plugin comercial para **Adobe Premiere Pro (UXP)** focado em **Eventos, Shows/DVD e Aftermovies**, com processamento **100% offline/local** (ideal para licença de pagamento único, sem mensalidade de servidor).

## Estrutura do Projeto

- `brand/` — Identidade visual oficial do **DropCut** (`logo-primary.svg`, `logo-wordmark-dark.svg`, `logo-wordmark-light.svg`, `brand-tokens.json`).
- `engine/` — Motor local offline (`Node.js` + `TypeScript` + `FFmpeg` + `HTDemucs ONNX` via `onnxruntime-node`) rodando em `http://127.0.0.1:48720`:
  - Separação de **Voz / Bateria / Baixo / Instrumentos** (2 stems ou 4 stems) direto do trecho cortado na timeline.
  - Detecção de **BPM e batidas/drops** para Beat Sync.
- `panel/` — Painel **UXP** nativo para **Adobe Premiere Pro (2025/2026/2027)**:
  - **Stems IA:** separa o clipe selecionado na timeline, importa para o bin `DropCut Stems` e posiciona sincronizado nas tracks abaixo.
  - **Beat & FX:** cria marcadores automáticos de batida na sequência e aplica efeitos rápidos de Aftermovie (`Punch Zoom`, `Beat Flash`, `Whip Blur`, `RGB Glitch`, `Bass Shake`, `Drop Zoom Out`).
  - **LUTs:** aba reservada para a etapa final do projeto.

---

## Como rodar e testar no Adobe Premiere Pro 2027

### 1. Iniciar o Motor Local (`engine`)
```powershell
cd C:\Users\roger\.gemini\antigravity\scratch\aftermovie-suite\engine
npm start
```

### 2. Compilar o Painel UXP (`panel`)
```powershell
cd C:\Users\roger\.gemini\antigravity\scratch\aftermovie-suite\panel
npm run build
```

### 3. Carregar no Adobe Premiere Pro 2027
1. No Premiere Pro 2027, vá em **Edit → Preferences → Plugins**, marque **Enable developer mode** e reinicie o Premiere.
2. Abra o **Adobe UXP Developer Tools (UDT)**.
3. Clique em **Add Plugin** e selecione:
   `C:\Users\roger\.gemini\antigravity\scratch\aftermovie-suite\panel\dist\manifest.json`
4. Clique em **Load** e abra no Premiere em **Window → Plugins → DropCut**.
