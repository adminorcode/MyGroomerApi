# Homologação na VPS (publish/homolog)

Mesmo padrão do `publish-homolog` da Journey Core: imagens `linux/arm64` no GHCR, deploy por SSH, Traefik na rede `tunnel_net` e Cloudflare Tunnel. Diretório próprio na VPS: `~/tiodepet-homolog`, isolado de `~/journeycore*`.

| Repositório | Workflow | Imagem | Faz na VPS |
| --- | --- | --- | --- |
| `adminorcode/MyGroomerApi` | `.github/workflows/publish-homolog.yml` | `ghcr.io/adminorcode/tiodepet-api` | copia Compose e `.env.homolog.example`, sobe Postgres/Redis/RabbitMQ, roda migrações, reinicia `api` (e `web`, se a imagem existir) |
| `adminorcode/MyGroomerApp` | `.github/workflows/publish-homolog.yml` | `ghcr.io/adminorcode/tiodepet-web` | `pull` e restart só do `web` |

Disparo: push (ou merge) na branch `publish/homolog` de cada repositório, ou `workflow_dispatch`.

Roteamento em `https://tiodepet-homolog.arcegax.com.br`:

- `/api/*`, `/socket.io/*`, `/health` → API (porta 3000)
- resto → web estática (nginx, porta 8080, fallback SPA)

## Configuração única

1. **Cloudflare Tunnel:** public hostname `tiodepet-homolog.arcegax.com.br` → o mesmo serviço Traefik usado pela Journey Core.
2. **Secrets nos dois repositórios** (ou secrets da organização `adminorcode`): `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_PORT` (opcional), `VPS_HOST_FINGERPRINT`, `GHCR_READ_TOKEN` (PAT com `read:packages` que enxergue os pacotes da `adminorcode`).
3. **Variável nos dois repositórios:** `VPS_HOMOLOG_DEPLOY_ENABLED=true`. Sem ela, só build e push das imagens. No App, `TIODEPET_HOMOLOG_HOST` troca o host embutido no bundle (padrão `tiodepet-homolog.arcegax.com.br`).
4. **Primeira execução da API:** cria `~/tiodepet-homolog/.env` a partir do exemplo e para. Preencha na VPS (senhas com `openssl rand -hex 32`) e rode de novo.
5. **Depois rode o workflow do App** (ou ele roda no push).

## Pendências que afetam o uso

- **E-mail:** o cadastro envia confirmação pelo Resend e o login exige e-mail confirmado. Sem `RESEND_API_KEY` e remetente de domínio verificado, o cadastro responde erro. Com `NODE_ENV=production`, o e-mail vai para o endereço real do usuário.
- **Google OAuth:** `GOOGLE_AUTH_OPTIONAL=true` deixa a API subir sem client; o botão do Google fica desligado (`/api/v1/runtime`). Para ligar, cadastre o callback `https://tiodepet-homolog.arcegax.com.br/api/v1/auth/google/callback` e preencha `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`.
- **Geoapify:** sem a chave, gravar endereço-base responde 503.
- **Sem seed:** o banco começa vazio (o seed local é restrito a `mygroomer_dev`/`mygroomer_e2e`).

## Operação na VPS

```bash
cd ~/tiodepet-homolog
docker compose --env-file .env -f docker-compose.vps-homolog.yml ps
docker compose --env-file .env -f docker-compose.vps-homolog.yml logs -f api
# Painel do RabbitMQ: ssh -L 25672:127.0.0.1:25672 <vps> → http://localhost:25672
```

Rollback: `IMAGE_TAG=sha-<commit> docker compose ... up -d api` (ou `web`).
