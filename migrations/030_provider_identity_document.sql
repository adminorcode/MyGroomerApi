-- Ticket 062 (épico 060, D11): a foto do RG ou da CNH é um anexo do cadastro profissional,
-- marcado por `kind`. Os anexos que já existem continuam como evidências (`evidence`).
-- O documento de identidade é sempre imagem (JPG ou PNG) e há no máximo um por profissional.
ALTER TABLE public.provider_registration_attachments
    ADD COLUMN kind varchar(20) NOT NULL DEFAULT 'evidence',
    ADD CONSTRAINT provider_registration_attachments_kind_check
        CHECK (kind IN ('evidence', 'identity_document')),
    ADD CONSTRAINT provider_registration_attachments_identity_image_check
        CHECK (kind <> 'identity_document' OR mime_type IN ('image/jpeg', 'image/png'));

CREATE UNIQUE INDEX provider_registration_attachments_one_identity_idx
    ON public.provider_registration_attachments(provider_id)
    WHERE kind = 'identity_document';
