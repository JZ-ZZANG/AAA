type AssetGroup<T> = { key: string; label: string; assets: T[] };
type ListOptions = { filter: string; selectedId: string; listEditing: boolean; collapsedGroups: Set<string> };

export function censorshipList<T extends { id: string; reviewStatus: string }>(
  groups: AssetGroup<T>[], { filter, selectedId, listEditing, collapsedGroups }: ListOptions
) {
  const filteredGroups = groups.map((group) => ({
    ...group,
    collapsed: collapsedGroups.has(group.key),
    assets: group.assets.filter((asset) =>
      filter === "all" || asset.reviewStatus === filter || (!listEditing && asset.id === selectedId)
    )
  })).filter((group) => group.assets.length);
  const visible = filteredGroups.flatMap((group) => group.collapsed ? [] : group.assets);
  const visibleListIds = visible.map((asset) => asset.id);

  // Keep the open image as the navigation anchor even when its group is collapsed.
  const navigation = filteredGroups.flatMap((group) =>
    group.collapsed ? group.assets.filter((asset) => asset.id === selectedId) : group.assets
  );
  const selected = navigation.find((asset) => asset.id === selectedId) || visible[0] || filteredGroups[0]?.assets[0];
  const index = navigation.indexOf(selected);
  return {
    filteredGroups, visibleListIds, selected,
    previousId: navigation[index - 1]?.id,
    nextId: navigation[index + 1]?.id
  };
}
