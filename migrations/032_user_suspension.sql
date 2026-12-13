-- Ticket 065 (épico 060): situação da conta (suspensão) e aviso por e-mail.
-- D05: a conta suspensa não entra, perde a sessão aberta e, se for de profissional, some da busca.
-- O histórico de suspensões e reativações fica no rastro do 069 (`admin_audit_log`, alvo `user`);
-- aqui fica só a situação vigente e o último aviso enviado ao usuário.

ALTER TABLE public.users
    ADD COLUMN suspended_at timestamptz,
    ADD COLUMN suspension_reason text,
    ADD COLUMN suspended_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN account_notice_status varchar(10),
    ADD COLUMN account_notice_recorded_at timestamptz,
    ADD CONSTRAINT users_suspension_check CHECK (
        (suspended_at IS NULL AND suspension_reason IS NULL AND suspended_by IS NULL)
        OR (suspended_at IS NOT NULL AND suspension_reason IS NOT NULL AND btrim(suspension_reason) <> '')
    ),
    ADD CONSTRAINT users_account_notice_check CHECK (
        (account_notice_status IS NULL AND account_notice_recorded_at IS NULL)
        OR (account_notice_status IN ('sent', 'logged', 'failed') AND account_notice_recorded_at IS NOT NULL)
    ),
    ADD CONSTRAINT users_admin_not_suspended_check CHECK (role <> 'admin' OR suspended_at IS NULL);
