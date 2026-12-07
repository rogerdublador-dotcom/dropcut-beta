# DropCut Beta Gate (Cloudflare Worker) & Gerador .exe / .dmg

## 1. Publicar o servidor de Login + Painel Admin + Feedback (100% grátis)
1. Entre na pasta `cloudflare-worker`:
   - Rode `npx wrangler login`
   - Crie o KV: `npx wrangler kv namespace create BETA_KV`
   - Cole o `id` gerado dentro de `cloudflare-worker/wrangler.toml`
   - Defina sua senha de painel e chave mestre:
     - `npx wrangler secret put ADMIN_TOKEN`
     - `npx wrangler secret put OWNER_KEY` (ex: `DC-OWNER-ROGER`)
     - `npx wrangler secret put FEEDBACK_WEBHOOK_URL` (opcional: webhook do Discord/Telegram/Make)
   - Publique: `npx wrangler deploy`
2. Copie a URL publicada (ex: `https://dropcut-beta-gate.SEU_USER.workers.dev`) e cole em `engine/beta-config.json` no campo `"betaApiUrl"`.

## 2. Gerenciar Testadores pelo Painel Web
- Abra no navegador: `https://SUA_URL_WORKER/api/beta/admin?token=SEU_ADMIN_TOKEN`
- As 5 vagas iniciais (`DCW1-8F3K9A`, `DCW2-4P7M2Q`, `DCM1-9X2R5T`, `DCM2-6L8V3N`, `DCM3-7H4Z2W`) aceitam **tanto Windows quanto Mac** por padrão e travam automaticamente no **1º computador** em que forem ativadas.
- Pelo painel web você pode:
  - **Gerar novos códigos** escolhendo nome, sistema (`Qualquer`, `Somente Windows` ou `Somente Mac`) e validade (`24h`, `48h`, `72h`, `5 dias`, `7 dias`), com limite padrão de 5 vagas (opcionalmente ajustável).
  - **Adicionar tempo (`+24h` / `+48h`)**, **Resetar PC**, **Revogar/Reativar** ou **Excluir** vagas.
  - Ler todos os **Feedbacks** enviados de dentro do plugin.

## 3. Gerar `.exe` (Windows) e `.dmg` (Mac)
- **Windows (`.exe`)**: rode `node scripts/build-win-exe.mjs` -> gera `releases/DropCut-Beta-Setup-Win64.exe`.
- **Mac (`.dmg`)**: suba a pasta em um repositório privado no GitHub e execute a Action **Build DropCut Beta (.exe + .dmg)** (ou rode `./scripts/build-mac-dmg.sh` em um Mac) -> gera `releases/DropCut-Beta-Mac.dmg`.
- **Overlays / Presets avulsos**: rode `node scripts/export-extras-pack.mjs` -> gera `releases/DropCut-Extras-Overlays-Pack.zip`.
