-- Ticket 070 (épico 060): convite de admin por e-mail.
-- D14: o convite cria uma conta nova de admin; nenhuma conta existente é promovida.
-- D16: o primeiro admin nasce de um convite criado no boot (`FIRST_ADMIN_EMAIL`), sem autor (`source = 'bootstrap'`).
-- O link leva um token aleatório; aqui fica só o hash SHA-256 dele. Validade: 7 dias (ADMIN_INVITE_TTL_DAYS).
-- Estados: pending → accepted | cancelled | superseded (reenvio cria um convite novo e substitui o anterior).
-- "Vencido" não é estado gravado: é `pending` com `expires_at` no passado.

CREATE TABLE public.admin_invites (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name varchar(160),
    email varchar(254) NOT NULL,
    token_hash char(64) NOT NULL UNIQUE,
    status varchar(12) NOT NULL DEFAULT 'pending',
    source varchar(12) NOT NULL DEFAULT 'admin',
    expires_at timestamptz NOT NULL,
    invited_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    previous_invite_id uuid REFERENCES public.admin_invites(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    accepted_at timestamptz,
    accepted_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
    closed_at timestamptz,
    closed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT admin_invites_status_check CHECK (status IN ('pending', 'accepted', 'cancelled', 'superseded')),
    CONSTRAINT admin_invites_source_check CHECK (source IN ('admin', 'bootstrap')),
    CONSTRAINT admin_invites_email_normalized_check CHECK (email = lower(btrim(email)) AND email <> ''),
    CONSTRAINT admin_invites_name_check CHECK (source = 'bootstrap' OR (name IS NOT NULL AND btrim(name) <> '')),
    CONSTRAINT admin_invites_accepted_check CHECK ((status = 'accepted') = (accepted_at IS NOT NULL)),
    CONSTRAINT admin_invites_closed_check CHECK ((status IN ('cancelled', 'superseded')) = (closed_at IS NOT NULL))
);

-- No máximo um convite pendente por e-mail: o reenvio fecha o anterior antes de criar o novo.
CREATE UNIQUE INDEX admin_invites_one_pending_per_email ON public.admin_invites (email) WHERE status = 'pending';
CREATE INDEX admin_invites_status_created_idx ON public.admin_invites (status, created_at DESC);
