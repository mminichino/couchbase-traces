import type { SidebarsConfig } from "@docusaurus/plugin-content-docs";

const sidebar: SidebarsConfig = {
  apisidebar: [
    {
      type: "doc",
      id: "api/couchbase-traces-external-api",
    },
    {
      type: "category",
      label: "Dashboards",
      link: {
        type: "doc",
        id: "api/dashboards",
      },
      items: [
        {
          type: "doc",
          id: "api/list-dashboards",
          label: "List Dashboards",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/create-dashboard",
          label: "Create Dashboard",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/get-dashboard",
          label: "Get Dashboard",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/update-dashboard",
          label: "Update Dashboard",
          className: "api-method put",
        },
        {
          type: "doc",
          id: "api/delete-dashboard",
          label: "Delete Dashboard",
          className: "api-method delete",
        },
        {
          type: "doc",
          id: "api/validate-dashboard",
          label: "Validate Dashboard",
          className: "api-method post",
        },
      ],
    },
    {
      type: "category",
      label: "Alerts",
      link: {
        type: "doc",
        id: "api/alerts",
      },
      items: [
        {
          type: "doc",
          id: "api/get-alert",
          label: "Get Alert",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/update-alert",
          label: "Update Alert",
          className: "api-method put",
        },
        {
          type: "doc",
          id: "api/delete-alert",
          label: "Delete Alert",
          className: "api-method delete",
        },
        {
          type: "doc",
          id: "api/list-alerts",
          label: "List Alerts",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/create-alert",
          label: "Create Alert",
          className: "api-method post",
        },
      ],
    },
    {
      type: "category",
      label: "Charts",
      link: {
        type: "doc",
        id: "api/charts",
      },
      items: [
        {
          type: "doc",
          id: "api/query-chart-series",
          label: "Query Chart Series Data",
          className: "api-method post",
        },
      ],
    },
    {
      type: "category",
      label: "Connections",
      link: {
        type: "doc",
        id: "api/connections",
      },
      items: [
        {
          type: "doc",
          id: "api/list-connections",
          label: "List Connections",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/create-connection",
          label: "Create Connection",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/get-connection",
          label: "Get Connection",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/update-connection",
          label: "Update Connection",
          className: "api-method put",
        },
        {
          type: "doc",
          id: "api/delete-connection",
          label: "Delete Connection",
          className: "api-method delete",
        },
      ],
    },
    {
      type: "category",
      label: "Sources",
      link: {
        type: "doc",
        id: "api/sources",
      },
      items: [
        {
          type: "doc",
          id: "api/list-sources",
          label: "List Sources",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/create-source",
          label: "Create Source",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/get-source",
          label: "Get Source",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/update-source",
          label: "Update Source",
          className: "api-method put",
        },
        {
          type: "doc",
          id: "api/delete-source",
          label: "Delete Source",
          className: "api-method delete",
        },
      ],
    },
    {
      type: "category",
      label: "Saved Searches",
      link: {
        type: "doc",
        id: "api/saved-searches",
      },
      items: [
        {
          type: "doc",
          id: "api/list-saved-searches",
          label: "List Saved Searches",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/create-saved-search",
          label: "Create Saved Search",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/get-saved-search",
          label: "Get Saved Search",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/update-saved-search",
          label: "Update Saved Search",
          className: "api-method put",
        },
        {
          type: "doc",
          id: "api/delete-saved-search",
          label: "Delete Saved Search",
          className: "api-method delete",
        },
      ],
    },
    {
      type: "category",
      label: "Team",
      link: {
        type: "doc",
        id: "api/team",
      },
      items: [
        {
          type: "doc",
          id: "api/get-team",
          label: "Get Team",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/list-team-members",
          label: "List Team Members",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/invite-team-member",
          label: "Invite Team Member",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/list-team-invitations",
          label: "List Team Invitations",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/delete-team-invitation",
          label: "Delete Team Invitation",
          className: "api-method delete",
        },
        {
          type: "doc",
          id: "api/remove-team-member",
          label: "Remove Team Member",
          className: "api-method delete",
        },
      ],
    },
    {
      type: "category",
      label: "Webhooks",
      link: {
        type: "doc",
        id: "api/webhooks",
      },
      items: [
        {
          type: "doc",
          id: "api/list-webhooks",
          label: "List Webhooks",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/create-webhook",
          label: "Create Webhook",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/validate-webhook",
          label: "Validate Webhook",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/update-webhook",
          label: "Update Webhook",
          className: "api-method put",
        },
        {
          type: "doc",
          id: "api/delete-webhook",
          label: "Delete Webhook",
          className: "api-method delete",
        },
      ],
    },
    {
      type: "category",
      label: "Search",
      link: {
        type: "doc",
        id: "api/search",
      },
      items: [
        {
          type: "doc",
          id: "api/search-events",
          label: "Search Raw Logs and Traces",
          className: "api-method post",
        },
      ],
    },
    {
      type: "category",
      label: "Reports",
      link: {
        type: "doc",
        id: "api/reports",
      },
      items: [
        {
          type: "doc",
          id: "api/create-report-job",
          label: "Create a report export job",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/get-report-job",
          label: "Get report job status",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/delete-report-job",
          label: "Delete a report job and its chunks",
          className: "api-method delete",
        },
        {
          type: "doc",
          id: "api/download-report-job",
          label: "Download completed report artifact",
          className: "api-method get",
        },
      ],
    },
    {
      type: "category",
      label: "Data",
      link: {
        type: "doc",
        id: "api/data",
      },
      items: [
        {
          type: "doc",
          id: "api/create-data-document-auto-id",
          label: "Create a document with server-generated ID",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/put-data-document",
          label: "Index or replace a document by ID",
          className: "api-method put",
        },
        {
          type: "doc",
          id: "api/get-data-document",
          label: "Retrieve a document by ID",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/delete-data-document",
          label: "Delete a document by ID",
          className: "api-method delete",
        },
        {
          type: "doc",
          id: "api/update-data-document",
          label: "Partially update a document by ID",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/bulk-data-operations",
          label: "Execute streaming NDJSON bulk operations",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/count-data-documents",
          label: "Count documents matching a Query DSL filter",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/delete-data-by-query",
          label: "Delete documents matching a Query DSL filter",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/update-data-by-query",
          label: "Update documents matching a Query DSL filter",
          className: "api-method post",
        },
        {
          type: "doc",
          id: "api/get-data-task",
          label: "Get background by-query task status",
          className: "api-method get",
        },
        {
          type: "doc",
          id: "api/cancel-data-task",
          label: "Cancel a running background by-query task",
          className: "api-method post",
        },
      ],
    },
  ],
};

export default sidebar.apisidebar;
