package com.riders.rider.feature.profile.domain

/**
 * One initials colour for the signed-in rider.
 * The access-token subject is the stable account id. The rider profile row
 * belongs to that account and does not change when the name, phone, or photo changes.
 */
data class RiderAvatarPalette(val background: Long, val foreground: Long)

private val RIDER_AVATAR_PALETTES = listOf(
    RiderAvatarPalette(0xFF1B4F72, 0xFFFFFFFF),
    RiderAvatarPalette(0xFF0F6B56, 0xFFFFFFFF),
    RiderAvatarPalette(0xFF1F4E8C, 0xFFFFFFFF),
    RiderAvatarPalette(0xFF5C3A7A, 0xFFFFFFFF),
    RiderAvatarPalette(0xFF8C3D2A, 0xFFFFFFFF),
    RiderAvatarPalette(0xFF0E5F66, 0xFFFFFFFF),
    RiderAvatarPalette(0xFF6E2E4A, 0xFFFFFFFF),
    RiderAvatarPalette(0xFF3E4F3A, 0xFFFFFFFF),
)

fun riderAvatarPalette(accountId: String): RiderAvatarPalette {
    val id = accountId.trim()
    if (id.isEmpty()) {
        return RIDER_AVATAR_PALETTES.first()
    }
    var hash = 0L
    for (character in id) {
        hash = (hash * 31 + character.code) and 0xFFFFFFFFL
    }
    return RIDER_AVATAR_PALETTES[(hash % RIDER_AVATAR_PALETTES.size).toInt()]
}

fun riderAvatarPaletteCount(): Int = RIDER_AVATAR_PALETTES.size

/** Display identity only. Authorization still uses the verified session. */
fun riderAccountId(accessToken: String?): String {
    val payload = accessToken?.split('.')?.getOrNull(1)?.takeIf { it.isNotBlank() } ?: return ""
    val padded = payload.replace('-', '+').replace('_', '/').let { raw ->
        raw + "=".repeat((4 - raw.length % 4) % 4)
    }
    val json = runCatching {
        String(java.util.Base64.getDecoder().decode(padded), Charsets.UTF_8)
    }.getOrNull() ?: return ""
    return Regex(""""sub"\s*:\s*"([^"\\]+)"""").find(json)?.groupValues?.get(1)?.trim().orEmpty()
}
