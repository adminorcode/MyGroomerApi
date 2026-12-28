-- Plano 074: espécies atendidas por serviço e gato sem porte.
-- `species` é text[] (e não pet_species[]) porque o pg entrega array de enum como texto.

-- D03: o padrão deixa os serviços já cadastrados só para cão.
ALTER TABLE public.provider_services
    ADD COLUMN species text[] NOT NULL DEFAULT '{dog}',
    ADD COLUMN price_cat numeric,
    ADD COLUMN duration_cat_minutes integer,
    ADD CONSTRAINT provider_services_species_check
        CHECK (cardinality(species) >= 1 AND species <@ ARRAY['dog', 'cat']::text[]),
    ADD CONSTRAINT provider_services_price_cat_check
        CHECK (price_cat IS NULL OR price_cat > 0),
    ADD CONSTRAINT provider_services_duration_cat_check
        CHECK (duration_cat_minutes IS NULL OR (duration_cat_minutes >= 1 AND duration_cat_minutes <= 600));

-- Pedidos abertos de gato sem duração gravada: ela vinha do porte, apagado logo abaixo.
UPDATE public.bookings AS booking
SET duration_minutes = CASE pet.size
        WHEN 'small' THEN offer.duration_small_minutes
        WHEN 'medium' THEN offer.duration_medium_minutes
        WHEN 'large' THEN offer.duration_large_minutes
    END
FROM public.pets AS pet, public.provider_services AS offer
WHERE booking.pet_id = pet.id
  AND booking.provider_service_id = offer.id
  AND pet.species = 'cat'
  AND booking.duration_minutes IS NULL
  AND booking.booking_status IN ('pending_confirmation', 'confirmed');

-- D02: gato tem porte único. O porte já cadastrado é descartado, sem volta.
ALTER TABLE public.pets ALTER COLUMN size DROP NOT NULL;
UPDATE public.pets SET size = NULL WHERE species = 'cat';
ALTER TABLE public.pets
    ADD CONSTRAINT pets_size_by_species CHECK ((species = 'cat') = (size IS NULL));
