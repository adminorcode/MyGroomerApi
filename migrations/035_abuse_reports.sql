-- Ticket 067 (épico 060, D07): denúncias de tutores e profissionais.
-- Quem denuncia escolhe a categoria e escreve o texto; fotos são opcionais. A equipe arquiva
-- ou conclui com motivo e pode suspender a conta denunciada (suspensão cautelar do 065).
--
-- Preservação das evidências (AC-06):
-- * `abuse_reports`: texto, categoria, alvo, autor e data nunca mudam. A única escrita aceita
--   depois do INSERT é a decisão da equipe, uma vez só (de `open` para `archived` ou
--   `concluded`, com motivo, autor e data). DELETE é recusado.
-- * `abuse_report_photos`: só INSERT; UPDATE e DELETE são recusados.
-- Os gatilhos recusam com SQLSTATE 55000. TRUNCATE não é bloqueado, porque o reset do banco de
-- e2e (`reset-e2e.ts`) limpa todas as tabelas. As chaves estrangeiras usam RESTRICT para que a
-- exclusão de uma conta ou de um atendimento não leve a denúncia junto.

CREATE TABLE public.abuse_reports (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reporter_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    -- `booking`: o atendimento é o alvo. `account`: a conta é o alvo.
    target_type varchar(10) NOT NULL,
    -- Atendimento denunciado ou, numa denúncia de conta feita a partir do atendimento, o contexto.
    booking_id uuid REFERENCES public.bookings(id) ON DELETE RESTRICT,
    -- Conta denunciada: a outra parte do atendimento ou o profissional do perfil público.
    reported_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    category varchar(20) NOT NULL,
    description text NOT NULL,
    status varchar(10) NOT NULL DEFAULT 'open',
    decision_reason text,
    decided_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
    decided_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT abuse_reports_target_type_check CHECK (target_type IN ('booking', 'account')),
    CONSTRAINT abuse_reports_booking_target_check CHECK (target_type <> 'booking' OR booking_id IS NOT NULL),
    CONSTRAINT abuse_reports_category_check CHECK (category IN ('mistreatment', 'safety', 'conduct', 'other')),
    CONSTRAINT abuse_reports_description_check CHECK (btrim(description) <> '' AND char_length(description) <= 2000),
    CONSTRAINT abuse_reports_not_self_check CHECK (reporter_id <> reported_user_id),
    CONSTRAINT abuse_reports_status_check CHECK (status IN ('open', 'archived', 'concluded')),
    CONSTRAINT abuse_reports_decision_check CHECK (
        (status = 'open' AND decision_reason IS NULL AND decided_by IS NULL AND decided_at IS NULL)
        OR (status <> 'open' AND decision_reason IS NOT NULL AND btrim(decision_reason) <> ''
            AND decided_by IS NOT NULL AND decided_at IS NOT NULL)
    )
);

-- Fila da equipe: abertas por categoria e data.
CREATE INDEX abuse_reports_queue_idx ON public.abuse_reports(status, created_at, id);
CREATE INDEX abuse_reports_reported_idx ON public.abuse_reports(reported_user_id, created_at DESC);
CREATE INDEX abuse_reports_reporter_idx ON public.abuse_reports(reporter_id, created_at DESC);

CREATE FUNCTION public.abuse_reports_preserve() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE'
        AND OLD.status = 'open'
        AND NEW.status IN ('archived', 'concluded')
        AND (to_jsonb(NEW) - ARRAY['status', 'decision_reason', 'decided_by', 'decided_at'])
            = (to_jsonb(OLD) - ARRAY['status', 'decision_reason', 'decided_by', 'decided_at']) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'abuse_reports keeps the report as filed; only one decision is accepted' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER abuse_reports_preserve
    BEFORE UPDATE OR DELETE ON public.abuse_reports
    FOR EACH ROW EXECUTE FUNCTION public.abuse_reports_preserve();

CREATE TABLE public.abuse_report_photos (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id uuid NOT NULL REFERENCES public.abuse_reports(id) ON DELETE RESTRICT,
    position smallint NOT NULL,
    mime_type varchar(20) NOT NULL,
    size_bytes integer NOT NULL,
    content bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT abuse_report_photos_mime_check CHECK (mime_type IN ('image/jpeg', 'image/png')),
    CONSTRAINT abuse_report_photos_size_check CHECK (size_bytes > 0 AND size_bytes = octet_length(content)),
    CONSTRAINT abuse_report_photos_position_check CHECK (position BETWEEN 0 AND 2),
    CONSTRAINT abuse_report_photos_position_unique UNIQUE (report_id, position)
);

CREATE FUNCTION public.abuse_report_photos_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'abuse_report_photos is append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER abuse_report_photos_append_only
    BEFORE UPDATE OR DELETE ON public.abuse_report_photos
    FOR EACH ROW EXECUTE FUNCTION public.abuse_report_photos_append_only();
