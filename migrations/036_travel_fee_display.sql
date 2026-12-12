-- Plano 059: taxa de deslocamento visível ao tutor antes do pedido.
-- O profissional escolhe sem taxa (`included`), valor fixo (`fixed`) ou valor por km (`per_km`).
-- "Sob consulta" (`on_request`) deixa de existir: não há base em produção, e os registros locais
-- e de e2e passam a `included`.
-- O pedido grava a taxa calculada pela API no envio; mudar a taxa do perfil depois não o altera.

ALTER TABLE public.providers
    DROP CONSTRAINT providers_travel_fee_mode_check,
    DROP CONSTRAINT providers_travel_fee_per_km_check,
    ADD COLUMN travel_fee_fixed numeric(10,2);

UPDATE public.providers SET travel_fee_mode = 'included', travel_fee_per_km = NULL
 WHERE travel_fee_mode = 'on_request';

ALTER TABLE public.providers
    ADD CONSTRAINT providers_travel_fee_mode_check CHECK (travel_fee_mode IS NULL OR travel_fee_mode IN ('included', 'fixed', 'per_km')),
    ADD CONSTRAINT providers_travel_fee_per_km_check CHECK (
        (travel_fee_mode = 'per_km' AND travel_fee_per_km IS NOT NULL AND travel_fee_per_km > 0 AND travel_fee_fixed IS NULL)
        OR (travel_fee_mode = 'fixed' AND travel_fee_fixed IS NOT NULL AND travel_fee_fixed > 0 AND travel_fee_per_km IS NULL)
        OR ((travel_fee_mode IS NULL OR travel_fee_mode = 'included') AND travel_fee_per_km IS NULL AND travel_fee_fixed IS NULL)
    );

ALTER TABLE public.bookings
    ADD COLUMN travel_fee_mode varchar(20),
    ADD COLUMN travel_fee_amount numeric(10,2),
    ADD COLUMN travel_fee_per_km numeric(10,2),
    ADD COLUMN travel_round_trip_km numeric(6,1),
    ADD CONSTRAINT bookings_travel_fee_check CHECK (
        (travel_fee_mode IS NULL AND travel_fee_amount IS NULL AND travel_fee_per_km IS NULL AND travel_round_trip_km IS NULL)
        OR (travel_fee_mode = 'included' AND travel_fee_amount = 0 AND travel_fee_per_km IS NULL AND travel_round_trip_km IS NULL)
        OR (travel_fee_mode = 'fixed' AND travel_fee_amount > 0 AND travel_fee_per_km IS NULL AND travel_round_trip_km IS NULL)
        OR (travel_fee_mode = 'per_km' AND travel_fee_per_km > 0
            AND (travel_fee_amount IS NULL OR travel_fee_amount >= 0)
            AND (travel_round_trip_km IS NULL OR travel_round_trip_km >= 0)
            AND ((travel_fee_amount IS NULL) = (travel_round_trip_km IS NULL)))
    );
