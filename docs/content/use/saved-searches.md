---
title: Saved searches
description:
  Save a search with its source, filter, columns, and sort order, organize saved
  searches with tags and favorites, and attach alerts.
sidebar_position: 3
---

# Saved searches

A saved search stores a search so that you and your team can reopen it with one
click. It is also the object that [alerts](./alerts.md) attach to.

## What is saved

A saved search records:

- the name,
- the source,
- the **SELECT** columns,
- the **WHERE** filter and its language (Lucene or SQL),
- the **ORDER BY** expression,
- the filters you added from the field sidebar,
- tags, and
- any alerts attached to it.

It does not record the time range, the histogram group by, or the analysis tab.
Pick the time range when you open it, as on any search.

## Save a search

1. On the [search page](./search.md), set the source, filter, columns, and sort
   order.
2. Select **Save** next to the search bar.
3. In the **Save Search** window, review the generated **SELECT**, **FROM**,
   **WHERE**, **ORDER BY**, and **FILTERS**, then enter a **Name**. The name is
   required.
4. Optionally select **Add Tag** to add tags.
5. Select **Save**. The page opens the new saved search.

If **SELECT** is empty, the saved search stores the source's default column
list.

## Open and manage saved searches

Open **Saved searches** in the left navigation to go to the list page. The
navigation entry also expands to show your favorites.

- Search by name or tag with **Search by name**, or narrow the list with
  **Filter by tag**.
- Switch between the **Grid view** (grouped by tag) and the **List view** (a
  table with name, tags, creator, and last updated time).
- Select the star on a saved search to add it to your favorites.
- An alert status icon on each saved search shows the state of its alerts.
- Delete a saved search from its card or row menu. A confirmation asks you to
  approve, and the action cannot be undone.

## Edit a saved search

When you open a saved search, the page shows a breadcrumb back to **Saved
Searches**, who created it and when it was last updated, and these controls:

- **Name**: select the title to rename the search in place.
- **Star**: add or remove it from your favorites.
- **Tags**: the tag button opens a picker to add or remove tags.
- **Update**: after changing the filter, columns, or sort order, select
  **Update** to write the changes back. Changes are not saved until you select
  it.
- **Alerts**: opens the alert settings for this search. See
  [Alerts](./alerts.md).
- **Menu**: the three-dot menu has **Save as New Search**, which copies the
  current state into a new saved search, and **Delete Saved Search**, which
  removes it and returns you to the list.

The page can also show a Terraform popover for the saved search, for managing it
as code.

## Permissions

Saved searches are shared with your team. Who can create, change, or delete them
is controlled by role. See [Role-based access control](../administer/rbac.md).

## Related pages

- [Search](./search.md)
- [Alerts](./alerts.md)
- [Reporting and data export](./reporting.md)
