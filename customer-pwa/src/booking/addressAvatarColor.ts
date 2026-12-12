const AVATAR_COLORS = ['#3D5A80', '#B45D3D', '#287A50', '#76538E', '#0D7377', '#A34F70', '#946515', '#546578'] as const;

// The saved address ID remains unchanged when its contact name is edited.
export function addressAvatarColor(addressId: string): string {
  let hash = 0;
  for (const char of addressId.trim()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length] ?? AVATAR_COLORS[0];
}
