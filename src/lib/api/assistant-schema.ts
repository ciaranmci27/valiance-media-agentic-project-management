/** Old installations can deploy the server just before applying the onboarding
 * migration. Handle only the database and PostgREST missing-schema codes. */
export function missingAssistantColumns(error: { code?: string } | null) {
  return error?.code === '42703' || error?.code === 'PGRST204';
}

export function missingAssistantTable(error: { code?: string } | null) {
  return error?.code === '42P01' || error?.code === 'PGRST205' || missingAssistantColumns(error);
}
