-- Plano 036: deslocamento estimado por distância e meio de transporte do profissional.
-- travel_mode nulo mantém o travel_gap_minutes como deslocamento de ida e de volta.
-- travel_minutes guarda o deslocamento estimado de cada solicitação (ida = volta); nulo em registros antigos.

ALTER TABLE public.providers
    ADD COLUMN travel_mode varchar(20),
    ADD CONSTRAINT providers_travel_mode_check CHECK (
        travel_mode IS NULL OR travel_mode IN ('vehicle', 'public_transport')
    );

ALTER TABLE public.bookings
    ADD COLUMN travel_minutes smallint,
    ADD CONSTRAINT bookings_travel_minutes_check CHECK (
        travel_minutes IS NULL OR travel_minutes BETWEEN 1 AND 240
    );
