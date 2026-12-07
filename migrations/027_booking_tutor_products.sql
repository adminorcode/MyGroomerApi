-- Plano 040: o tutor informa na solicitação os produtos que vai levar.
-- Nulo quando a opção está desligada; quando ligada, texto não vazio de até 500 caracteres.

ALTER TABLE public.bookings
    ADD COLUMN tutor_products text,
    ADD CONSTRAINT bookings_tutor_products_check CHECK (
        tutor_products IS NULL OR (btrim(tutor_products) <> '' AND char_length(tutor_products) <= 500)
    );
