/** Limite upload AOI due-diligence (file GeoJSON totali). Non alza USER_UPLOADS_MAX_FILE_SIZE globale. */
export const AOI_UPLOAD_MAX_BYTES = 25 * 1024 * 1024

export const AOI_UPLOAD_MAX_MB = Math.round(AOI_UPLOAD_MAX_BYTES / 1024 / 1024)
