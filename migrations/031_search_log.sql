-- Ticket 068 (épico 060): registro das buscas do tutor para as métricas do beta.
-- Cada linha é uma busca de cobertura feita por conta de tutor. Sem dado pessoal (AC-04):
-- não há usuário, endereço digitado, texto livre nem coordenadas. Só a área (bairro ou,
-- sem bairro reconhecível, a cidade), o serviço ou a categoria filtrados, o dia e se houve resultado.

CREATE TABLE public.search_log (
    id bigserial PRIMARY KEY,
    searched_on date NOT NULL,
    area_kind varchar(12) NOT NULL,
    area varchar(80),
    city varchar(80),
    service_id uuid REFERENCES public.services(id) ON DELETE SET NULL,
    category_id uuid REFERENCES public.categories(id) ON DELETE SET NULL,
    has_result boolean NOT NULL,
    CONSTRAINT search_log_area_kind_check CHECK (area_kind IN ('neighborhood', 'city', 'unknown')),
    CONSTRAINT search_log_area_check CHECK (
        (area_kind = 'unknown' AND area IS NULL AND city IS NULL)
        OR (area_kind = 'city' AND area IS NOT NULL AND btrim(area) <> '')
        OR (area_kind = 'neighborhood' AND area IS NOT NULL AND btrim(area) <> '')
    )
);

CREATE INDEX search_log_searched_on_idx ON public.search_log (searched_on, has_result);

-- Início do registro: a data em que esta migration foi aplicada (schema_migrations.applied_at).
-- O painel avisa que buscas anteriores a ela não existem.

