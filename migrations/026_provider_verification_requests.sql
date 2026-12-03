-- Plano 058: pedidos de validação do cadastro profissional e decisões da equipe.
-- As linhas formam o histórico (AC-05): a aplicação nunca as apaga. Elas só saem junto com o
-- profissional (exclusão da conta). Autor e decisor ficam nulos se o usuário for removido.

CREATE TABLE public.provider_verification_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_id uuid NOT NULL REFERENCES public.providers(id) ON DELETE CASCADE,
    status varchar(20) NOT NULL DEFAULT 'pending',
    submitted_at timestamptz NOT NULL DEFAULT now(),
    submitted_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    decided_at timestamptz,
    decided_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    reason text,
    notice_status varchar(10),
    notice_recorded_at timestamptz,
    CONSTRAINT provider_verification_requests_status_check CHECK (
        status IN ('pending', 'approved', 'changes_requested')
    ),
    CONSTRAINT provider_verification_requests_decision_check CHECK (
        (status = 'pending' AND decided_at IS NULL AND decided_by IS NULL AND reason IS NULL)
        OR (status = 'approved' AND decided_at IS NOT NULL AND reason IS NULL)
        OR (status = 'changes_requested' AND decided_at IS NOT NULL
            AND reason IS NOT NULL AND btrim(reason) <> '' AND char_length(reason) <= 500)
    ),
    CONSTRAINT provider_verification_requests_notice_check CHECK (
        (notice_status IS NULL AND notice_recorded_at IS NULL)
        OR (status <> 'pending' AND notice_status IN ('sent', 'logged', 'failed') AND notice_recorded_at IS NOT NULL)
    )
);

CREATE UNIQUE INDEX provider_verification_requests_one_pending_idx
    ON public.provider_verification_requests(provider_id)
    WHERE status = 'pending';

CREATE INDEX provider_verification_requests_provider_idx
    ON public.provider_verification_requests(provider_id, submitted_at DESC, id);

CREATE INDEX provider_verification_requests_status_idx
    ON public.provider_verification_requests(status, submitted_at);
