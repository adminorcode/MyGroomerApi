import { SQL } from 'drizzle-orm'
import { sql } from '../../shared/db/drizzle'
import { providerServices } from './provider.table'
import { ServiceSpecies } from './provider.types'

/** Plano 074: menor preço de cada espécie. `price` cobre o serviço da rota antiga, sem preço por porte. */
export const speciesPriceSql: Record<ServiceSpecies, SQL> = {
    dog: sql`COALESCE(LEAST(${providerServices.price_small}, ${providerServices.price_medium}, ${providerServices.price_large}), ${providerServices.price})`,
    cat: sql`COALESCE(${providerServices.price_cat}, ${providerServices.price})`,
}
