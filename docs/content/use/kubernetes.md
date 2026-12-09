---
title: Kubernetes
description:
  Monitor pods, nodes, and namespaces with the Kubernetes preset dashboard and
  the metrics and events it expects.
sidebar_position: 8
---

# Kubernetes

The Kubernetes preset dashboard shows the health and resource use of pods,
nodes, and namespaces, together with the latest warning events and logs for the
entity you select. It is built from a metrics source and a logs source that you
already have in Couchbase Traces. It does not store any data of its own.

![The Kubernetes dashboard showing pod CPU and memory charts and the pods table](/img/screenshots/dashboards/kubernetes.png)

## Open the dashboard

Select **Dashboards**, then the **Kubernetes** card ("Kubernetes cluster
monitoring and pod health"). You can also search for it in the command palette.
The page is at `/kubernetes`.

Access to this page is controlled by the `presetViews` feature privilege. See
[roles and permissions](../administer/rbac.md).

## What data it needs

The dashboard needs two sources:

- A **metrics source** that holds Kubernetes metrics from the OpenTelemetry
  collector `k8scluster` receiver.
- A **logs source** that holds Kubernetes events, and the logs and spans for the
  entities you drill into.

The header has a source picker for each. When you pick one, the dashboard
switches the other to its correlated source and shows a notification. If the
source you picked has no correlated source, it shows a warning. Set correlations
in the source settings with **Correlated Metric Source** on a log source and
**Correlated Log Source** on a metric source.

### Metrics

The charts and tables query these metrics from the gauge and sum tables of the
metrics source:

| Tab        | Metrics                                                                                                                                                                             |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pods       | `k8s.pod.phase`, `k8s.container.restarts`, `k8s.pod.uptime`, `k8s.pod.cpu.utilization`, `k8s.pod.cpu_limit_utilization`, `k8s.pod.memory.usage`, `k8s.pod.memory_limit_utilization` |
| Nodes      | `k8s.node.cpu.utilization`, `k8s.node.memory.usage`, `k8s.node.condition_ready`, `k8s.node.uptime`                                                                                  |
| Namespaces | `k8s.pod.cpu.utilization`, `k8s.pod.memory.usage`, `k8s.namespace.phase`                                                                                                            |

Grouping and filtering use these resource attributes: `k8s.pod.name`,
`k8s.namespace.name`, `k8s.node.name`, `k8s.deployment.name`, and
`k8s.cluster.name`. The `k8sattributes` processor in the collector is the usual
way to add them to telemetry. See
[OpenTelemetry collector](../ingest/opentelemetry-collector.md) for the
receivers and processors included in the bundled collector.

Pod CPU and memory columns that show a dash have no limit metrics
(`k8s.pod.cpu_limit_utilization` or `k8s.pod.memory_limit_utilization`) for that
pod, usually because no limit is set.

### Warning events

The **Latest Kubernetes Warning Events** table on the Pods tab reads log records
from the logs source where the log attributes contain `k8s.resource.name` equal
to `events` and the event type is not `Normal`. The columns come from the event
object in the log record:

| Column    | Source field in the log attributes  |
| --------- | ----------------------------------- |
| Timestamp | The log source timestamp expression |
| Severity  | `object.type`                       |
| Kind      | `object.regarding.kind`             |
| Name      | `object.regarding.name`             |
| Message   | `object.note`                       |

The table reads from the log source's **Log Attributes Expression**, which
defaults to `LogAttributes`. It shows the latest 200 events in the selected time
range.

The bundled collector lists the `k8scluster` receiver but no Kubernetes events
receiver. Events must arrive in the format above from your own collector
configuration or another pipeline. If you do not ingest events, the table is
empty and the metrics views still work.

## Use the dashboard

### Header and filters

- The time picker sets the range for every view. The refresh button reloads the
  dashboard once. There is no auto-refresh on this page.
- The filter row has dropdowns for **Pod**, **Deployment**, **Node**,
  **Namespace**, and **Cluster**, listing the values found in the metrics
  source.
- The link button next to the dropdowns narrows each dropdown to values that
  match the other selections. It is off by default because it can be slow on
  large datasets.
- The search box accepts a Lucene condition (for example `column:foo`) that
  applies to every chart and table on the page.

### Pods tab

- **CPU Usage** and **Memory Usage** charts, averaged and grouped by pod.
- A **Pods** table with columns Name, Namespace, Node, Status, CPU/Limit,
  Mem/Limit, Age, and Restarts. Use the segmented control to show **Running**,
  **Succeeded**, **Pending**, **Failed**, or **All** pods. It starts on
  **Running** and switches to **All** when you enter a search. Status,
  CPU/Limit, Mem/Limit, Age, and Restarts are sortable, and the table starts
  sorted by restarts in descending order. Restart counts turn yellow at 5 and
  red at 10.
- The **Latest Kubernetes Warning Events** table.

If the pods table reaches 10,000 rows, a notice says it shows the first 10,000
pods and asks you to narrow the filters.

### Nodes tab

CPU and memory charts grouped by node, and a table with Node, Status, CPU,
Memory, and Uptime.

### Namespaces tab

CPU and memory charts that sum pod usage by namespace, and a table with
Namespace, Phase, CPU, and Memory.

### Entity details

Select a row to open a side panel for that pod, node, or namespace. The
selection is stored in the URL (`podName`, `nodeName`, or `namespaceName`), so
you can share a link to it. Each panel shows the entity's properties, CPU and
memory charts, and the latest logs and spans for it. The pod panel also shows
the pod's latest events and its node, UID, namespace, and deployment. Select a
log row in the panel to open the row detail view, as in [search](./search.md).

## How it works

The dashboard runs the same aggregations as the
[chart explorer](./chart-explorer.md) against the metrics source, using
`last_value`, `avg`, and `sum` over the gauge and sum tables, grouped by the
Kubernetes resource attributes. The events table and side panel logs run Lucene
filters against the logs source.

For metric types and how they are stored, see [metrics](./metrics.md).
