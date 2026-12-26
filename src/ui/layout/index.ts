export {
  AppearanceProvider,
  useAppearance,
} from "./AppearanceProvider";
export { AppearanceModal, type AppearanceModalProps } from "./AppearanceModal";
export {
  PluginSlot,
  SlotErrorBoundary,
  PLUGIN_SLOT_NAMES,
  DEFAULT_SLOT_REGISTRY,
  isAllowedSlotName,
  getSortedSlotEntries,
  type PluginSlotName,
  type PluginSlotEntry,
  type PluginSlotRegistry,
  type PluginSlotProps,
  type SlotErrorBoundaryProps,
} from "./PluginSlot";
export {
  HoverUserCard,
  type HoverUserCardProps,
  type HoverUserCardData,
} from "./HoverUserCard";
export {
  SiteHeader,
  type SiteHeaderProps,
  type HeaderUser,
  type SearchSuggestion,
} from "./SiteHeader";
export { SiteFooter, type SiteFooterProps } from "./SiteFooter";
export {
  ForumShell,
  type ForumShellProps,
  type ForumCategoryItem,
  type ForumQuickNavItem,
} from "./ForumShell";
export { DetailShell, type DetailShellProps, type TocItem } from "./DetailShell";
export { AdminShell, type AdminShellProps, type AdminNavItem } from "./AdminShell";
export {
  AppFrame,
  ForumHomeFrame,
  type AppFrameProps,
  type ForumHomeFrameProps,
} from "./AppFrame";
export {
  HomePageShell,
  DEFAULT_FORUM_CATEGORIES,
  HOME_SORT_OPTIONS,
  type HomePageShellProps,
  type HomePageTopicSummary,
  type HomeSortOption,
} from "./HomePageShell";
