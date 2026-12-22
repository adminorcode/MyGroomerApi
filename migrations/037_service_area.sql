-- Plano 038: área de atendimento por raio (desligável), cidades e bairros.
-- `radius_km` continua gravado com o raio desligado, para voltar ao religar.

ALTER TABLE public.providers
    ADD COLUMN radius_enabled boolean NOT NULL DEFAULT true,
    -- Lugar público da base (bairro e cidade). Nulo até o profissional salvar o local de novo.
    ADD COLUMN base_district varchar(100),
    ADD COLUMN base_city varchar(100),
    ADD COLUMN base_state varchar(2);

CREATE TABLE public.provider_service_areas (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_id uuid NOT NULL REFERENCES public.providers(id) ON DELETE CASCADE,
    kind varchar(10) NOT NULL,
    mode varchar(10) NOT NULL,
    name varchar(100) NOT NULL,
    city varchar(100) NOT NULL,
    state varchar(2) NOT NULL,
    -- Nomes sem acento e em minúsculas, gravados pela API com a mesma função usada na busca.
    name_key varchar(100) NOT NULL,
    city_key varchar(100) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT provider_service_areas_kind_check CHECK (kind IN ('city', 'district')),
    CONSTRAINT provider_service_areas_mode_check CHECK (mode IN ('include', 'exclude')),
    CONSTRAINT provider_service_areas_city_check CHECK (kind <> 'city' OR (mode = 'include' AND name_key = city_key)),
    CONSTRAINT provider_service_areas_state_check CHECK (state ~ '^[A-Z]{2}$'),
    CONSTRAINT provider_service_areas_keys_check CHECK (name_key <> '' AND city_key <> ''),
    CONSTRAINT provider_service_areas_unique UNIQUE (provider_id, kind, mode, name_key, city_key, state)
);

-- Situação do endereço no envio do pedido. Só o profissional lê; nulo nos pedidos anteriores.
ALTER TABLE public.bookings
    ADD COLUMN area_status varchar(10),
    ADD CONSTRAINT bookings_area_status_check CHECK (area_status IS NULL OR area_status IN ('inside', 'outside', 'unknown'));

-- Bairro e cidade de uma coordenada arredondada em 4 casas (cerca de 11 m).
CREATE TABLE public.geocode_place_cache (
    latitude numeric(7,4) NOT NULL,
    longitude numeric(7,4) NOT NULL,
    districts text[] NOT NULL DEFAULT '{}',
    city varchar(100) NOT NULL,
    state varchar(2) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (latitude, longitude)
);
