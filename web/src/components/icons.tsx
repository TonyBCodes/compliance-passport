/**
 * icons.tsx — maps the icon names used in brand.ts to real icon drawings.
 *
 * Why a map: brand.ts stays plain data (just the word "bell"), and only this
 * file knows which icon library we use (lucide-react). Swapping libraries
 * later means editing one file.
 */
import { Bell, FolderCheck, Share2, Sparkles, UploadCloud, Users, type LucideIcon } from 'lucide-react';
import type { Feature } from '@/config/brand';

export const ICONS: Record<Feature['icon'], LucideIcon> = {
  upload: UploadCloud,
  sparkles: Sparkles,
  bell: Bell,
  folder: FolderCheck,
  share: Share2,
  users: Users,
};
