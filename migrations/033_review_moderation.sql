-- Ticket 066 (épico 060): moderação de avaliações (D06).
-- A avaliação inteira (nota e texto) pode ser ocultada por ofensa, dado pessoal ou conteúdo sem
-- relação com o atendimento. A nota e o texto nunca são editados. A oculta sai do perfil público,
-- da média e da contagem do profissional; restaurar devolve. O histórico de cada ação fica no
-- rastro do 069 (`admin_audit_log`, alvo `review`); aqui fica só a situação vigente, a última
-- restauração e o último aviso ao autor.

ALTER TABLE public.reviews
    ADD COLUMN hidden_at timestamptz,
    ADD COLUMN hidden_reason varchar(20),
    ADD COLUMN hidden_note text,
    ADD COLUMN hidden_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN restored_at timestamptz,
    ADD COLUMN restore_reason text,
    ADD COLUMN restored_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN moderation_notice_status varchar(10),
    ADD COLUMN moderation_notice_recorded_at timestamptz,
    ADD CONSTRAINT reviews_hidden_check CHECK (
        (hidden_at IS NULL AND hidden_reason IS NULL AND hidden_note IS NULL AND hidden_by IS NULL)
        OR (hidden_at IS NOT NULL AND hidden_reason IS NOT NULL AND hidden_reason IN ('offensive', 'personal_data', 'unrelated'))
    ),
    ADD CONSTRAINT reviews_restore_check CHECK (
        (restored_at IS NULL AND restore_reason IS NULL AND restored_by IS NULL)
        OR (restored_at IS NOT NULL AND restore_reason IS NOT NULL AND btrim(restore_reason) <> '')
    ),
    ADD CONSTRAINT reviews_moderation_notice_check CHECK (
        (moderation_notice_status IS NULL AND moderation_notice_recorded_at IS NULL)
        OR (moderation_notice_status IS NOT NULL AND moderation_notice_status IN ('sent', 'logged', 'failed') AND moderation_notice_recorded_at IS NOT NULL)
    );

-- Média e contagem do perfil e da busca leem só as visíveis.
CREATE INDEX reviews_visible_provider_idx ON public.reviews (provider_user_id) WHERE hidden_at IS NULL;
-- Lista do admin, mais recente primeiro.
CREATE INDEX reviews_created_at_idx ON public.reviews (created_at DESC, id DESC);
