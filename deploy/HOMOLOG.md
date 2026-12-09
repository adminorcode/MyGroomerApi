# Homologação na VPS (publish/homolog)

O guia completo fica no repositório de planos e infra, na `main`:
[docs/setup/homolog-vps.md](https://github.com/LucasArcega/tiodepetapp/blob/main/docs/setup/homolog-vps.md).

Ele cobre o Cloudflare Tunnel, a chave SSH, o token do GHCR, os secrets e as variáveis de cada repositório, o `.env` da VPS, as chaves externas, a operação e o rollback.

Arquivos deste repositório usados na homologação:

- `.github/workflows/publish-homolog.yml`
- `Dockerfile`
- `deploy/docker-compose.vps-homolog.yml`
- `deploy/.env.homolog.example`
