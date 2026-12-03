-- Plano 054: saúde e cuidados do pet em itens, com vacinação em três respostas.

ALTER TABLE public.pets
    ADD COLUMN vaccination_status varchar(16),
    ADD COLUMN care_nothing_to_report boolean NOT NULL DEFAULT false;

ALTER TABLE public.pets
    ADD CONSTRAINT pets_vaccination_status_check CHECK (
        vaccination_status IS NULL OR vaccination_status IN ('up_to_date', 'not_up_to_date', 'unknown')
    );

UPDATE public.pets
SET vaccination_status = CASE WHEN vaccination_up_to_date THEN 'up_to_date' ELSE 'not_up_to_date' END
WHERE vaccination_up_to_date IS NOT NULL;

CREATE TABLE public.pet_care_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pet_id uuid NOT NULL REFERENCES public.pets(id) ON DELETE CASCADE,
    kind varchar(24) NOT NULL,
    detail text,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT pet_care_items_kind_check CHECK (
        kind IN ('allergy', 'dryer_stress', 'stranger_agitation', 'medication', 'senior_special_care', 'other')
    ),
    CONSTRAINT pet_care_items_detail_not_blank CHECK (detail IS NULL OR btrim(detail) <> ''),
    CONSTRAINT pet_care_items_pet_kind_unique UNIQUE (pet_id, kind)
);

INSERT INTO public.pet_care_items (pet_id, kind, detail)
SELECT id, 'allergy', btrim(allergies)
FROM public.pets
WHERE NULLIF(btrim(allergies), '') IS NOT NULL;

INSERT INTO public.pet_care_items (pet_id, kind, detail)
SELECT id, 'medication', btrim(medications)
FROM public.pets
WHERE NULLIF(btrim(medications), '') IS NOT NULL;

INSERT INTO public.pet_care_items (pet_id, kind, detail)
SELECT id, 'senior_special_care', btrim(special_care)
FROM public.pets
WHERE NULLIF(btrim(special_care), '') IS NOT NULL;

INSERT INTO public.pet_care_items (pet_id, kind, detail)
SELECT id, 'other', concat_ws(
    E'\n',
    'Comportamento: ' || NULLIF(btrim(behavior), ''),
    'Condições de saúde: ' || NULLIF(btrim(health_conditions), ''),
    'Observações: ' || NULLIF(btrim(notes), '')
)
FROM public.pets
WHERE NULLIF(btrim(behavior), '') IS NOT NULL
   OR NULLIF(btrim(health_conditions), '') IS NOT NULL
   OR NULLIF(btrim(notes), '') IS NOT NULL;

ALTER TABLE public.pets
    DROP COLUMN allergies,
    DROP COLUMN medications,
    DROP COLUMN health_conditions,
    DROP COLUMN behavior,
    DROP COLUMN special_care,
    DROP COLUMN notes,
    DROP COLUMN vaccination_up_to_date;
