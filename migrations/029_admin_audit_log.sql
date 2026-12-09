-- Ticket 069 (épico 060): rastro das ações do admin.
-- Cada linha registra quem da equipe fez o quê, em qual alvo, quando e por quê (AC-01).
-- A tabela só recebe INSERT (AC-05): um gatilho recusa UPDATE e DELETE de linha. A única
-- exceção é o `ON DELETE SET NULL` do autor quando a conta é excluída; o nome do autor fica
-- guardado em `actor_name` para o histórico continuar legível. TRUNCATE não é bloqueado
-- porque o reset do banco de e2e limpa todas as tabelas.

CREATE TABLE public.admin_audit_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
    actor_name text NOT NULL,
    action text NOT NULL,
    target_type text NOT NULL,
    target_id text NOT NULL,
    reason text,
    changes jsonb,
    kind varchar(5) NOT NULL DEFAULT 'write',
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT admin_audit_log_action_check CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
    CONSTRAINT admin_audit_log_target_type_check CHECK (target_type ~ '^[a-z][a-z0-9_]*$'),
    CONSTRAINT admin_audit_log_target_id_check CHECK (btrim(target_id) <> ''),
    CONSTRAINT admin_audit_log_kind_check CHECK (kind IN ('write', 'read')),
    CONSTRAINT admin_audit_log_reason_check CHECK (reason IS NULL OR btrim(reason) <> '')
);

CREATE INDEX admin_audit_log_target_idx
    ON public.admin_audit_log(target_type, target_id, created_at DESC, id DESC);

CREATE INDEX admin_audit_log_actor_idx
    ON public.admin_audit_log(actor_id, created_at DESC, id DESC);

CREATE INDEX admin_audit_log_created_idx
    ON public.admin_audit_log(created_at DESC, id DESC);

CREATE FUNCTION public.admin_audit_log_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE'
        AND OLD.actor_id IS NOT NULL
        AND NEW.actor_id IS NULL
        AND (to_jsonb(NEW) - 'actor_id') = (to_jsonb(OLD) - 'actor_id') THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'admin_audit_log is append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER admin_audit_log_append_only
    BEFORE UPDATE OR DELETE ON public.admin_audit_log
    FOR EACH ROW EXECUTE FUNCTION public.admin_audit_log_append_only();
