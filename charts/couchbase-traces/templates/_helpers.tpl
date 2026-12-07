{{/*
Expand the name of the chart.
*/}}
{{- define "couchbase-traces.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
*/}}
{{- define "couchbase-traces.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Create chart name and version as used by the chart label.
*/}}
{{- define "couchbase-traces.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels.
*/}}
{{- define "couchbase-traces.labels" -}}
helm.sh/chart: {{ include "couchbase-traces.chart" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: {{ include "couchbase-traces.name" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
{{- end }}

{{/*
Component selector labels. Usage: include "couchbase-traces.componentSelectorLabels" (dict "root" . "component" "app")
*/}}
{{- define "couchbase-traces.componentSelectorLabels" -}}
app.kubernetes.io/name: {{ include "couchbase-traces.name" .root }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{/*
Component full labels. Usage: include "couchbase-traces.componentLabels" (dict "root" . "component" "app")
*/}}
{{- define "couchbase-traces.componentLabels" -}}
{{ include "couchbase-traces.labels" .root }}
{{ include "couchbase-traces.componentSelectorLabels" . }}
{{- end }}

{{/*
ServiceAccount name.
*/}}
{{- define "couchbase-traces.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "couchbase-traces.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{/*
Runtime Secret name.
*/}}
{{- define "couchbase-traces.secretName" -}}
{{- if .Values.auth.existingSecret }}
{{- .Values.auth.existingSecret }}
{{- else }}
{{- include "couchbase-traces.fullname" . }}
{{- end }}
{{- end }}

{{/*
Setup Job Secret name. When running as a pre-install/pre-upgrade hook without an
existingSecret, the main chart Secret does not exist yet during hook execution,
so setup uses its own hook-scoped Secret.
*/}}
{{- define "couchbase-traces.setupSecretName" -}}
{{- if .Values.auth.existingSecret }}
{{- .Values.auth.existingSecret }}
{{- else if .Values.setup.hook.enabled }}
{{- printf "%s-setup" (include "couchbase-traces.fullname" .) }}
{{- else }}
{{- include "couchbase-traces.fullname" . }}
{{- end }}
{{- end }}

{{/*
Container image reference defaulting tag to .Chart.AppVersion.
Usage: include "couchbase-traces.image" (dict "image" .Values.app.image "chart" .Chart)
*/}}
{{- define "couchbase-traces.image" -}}
{{- $tag := default .chart.AppVersion .image.tag -}}
{{- printf "%s:%s" .image.repository $tag -}}
{{- end }}

{{/*
Component resource/service names.
*/}}
{{- define "couchbase-traces.appFullname" -}}
{{- printf "%s-app" (include "couchbase-traces.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "couchbase-traces.ingestFullname" -}}
{{- printf "%s-ingest" (include "couchbase-traces.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "couchbase-traces.reporterFullname" -}}
{{- printf "%s-reporter" (include "couchbase-traces.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "couchbase-traces.otelCollectorFullname" -}}
{{- printf "%s-otel-collector" (include "couchbase-traces.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Resolved FRONTEND_URL for redirects and UI hints.
*/}}
{{- define "couchbase-traces.frontendUrl" -}}
{{- if .Values.app.frontendUrl -}}
{{- .Values.app.frontendUrl -}}
{{- else if and .Values.ingress.enabled (gt (len .Values.ingress.hosts) 0) -}}
{{- $scheme := ternary "https" "http" (gt (len .Values.ingress.tls) 0) -}}
{{- $host := (index .Values.ingress.hosts 0).host -}}
{{- printf "%s://%s" $scheme $host -}}
{{- else -}}
{{- printf "http://localhost:%v" .Values.app.service.appPort -}}
{{- end -}}
{{- end }}

{{/*
DEFAULT_CONNECTIONS JSON using Kubernetes $(VAR) expansion so credentials stay in Secret.
*/}}
{{- define "couchbase-traces.defaultConnectionsJson" -}}
{{- if .Values.defaultConnections.overrideJson -}}
{{- .Values.defaultConnections.overrideJson -}}
{{- else -}}
{{- $hasMon := ne .Values.auth.monitorUser "" -}}
{{- $monUser := ternary "$(CBT_COUCHBASE_MONITOR_USER)" "" $hasMon -}}
{{- $monPass := ternary "$(CBT_COUCHBASE_MONITOR_PASSWORD)" "" $hasMon -}}
{{- list (dict
  "name" .Values.defaultConnections.name
  "kind" "couchbase"
  "host" .Values.couchbase.connectionString
  "username" "$(CBT_COUCHBASE_QUERY_USER)"
  "password" "$(CBT_COUCHBASE_QUERY_PASSWORD)"
  "monitorUsername" $monUser
  "monitorPassword" $monPass
) | toJson -}}
{{- end -}}
{{- end }}

{{/*
TLS CA certificate file path inside containers when caSecretName is set.
*/}}
{{- define "couchbase-traces.caCertPath" -}}
{{- if .Values.couchbase.tls.caSecretName -}}
{{- printf "/etc/cbt/certs/%s" .Values.couchbase.tls.caSecretKey -}}
{{- end -}}
{{- end }}

{{/*
Validate chart values early so invalid configurations fail at render/lint time.
*/}}
{{- define "couchbase-traces.validateValues" -}}
{{- if eq (trim .Values.couchbase.connectionString) "" -}}
{{- fail "couchbase.connectionString must not be empty" -}}
{{- end -}}
{{- if and (eq .Values.auth.existingSecret "") (ne .Values.auth.ingestToken "") (lt (len .Values.auth.ingestToken) 32) -}}
{{- fail "auth.ingestToken must be at least 32 characters" -}}
{{- end -}}
{{- if and (eq .Values.auth.existingSecret "") (ne .Values.auth.reporterToken "") (lt (len .Values.auth.reporterToken) 32) -}}
{{- fail "auth.reporterToken must be at least 32 characters" -}}
{{- end -}}
{{- if and .Values.reporter.enabled (eq .Values.auth.existingSecret "") (eq .Values.auth.reporterToken "") -}}
{{- fail "reporter.enabled=true requires auth.reporterToken (>= 32 chars) or auth.existingSecret (with a reporter-token key); set reporter.enabled=false to disable the reporter" -}}
{{- end -}}
{{- if not (has .Values.otelCollector.mode (list "opamp" "standalone")) -}}
{{- fail "otelCollector.mode must be either \"opamp\" or \"standalone\"" -}}
{{- end -}}
{{- if eq .Values.otelCollector.mode "standalone" -}}
  {{- if and (ne .Values.otelCollector.standaloneAuth.oidcIssuerUrl "") (eq .Values.otelCollector.standaloneAuth.oidcAudience "") -}}
    {{- fail "otelCollector.standaloneAuth.oidcAudience is required when oidcIssuerUrl is set" -}}
  {{- end -}}
  {{- if and (ne .Values.otelCollector.standaloneAuth.oidcIssuerUrl "") (ne .Values.otelCollector.standaloneAuth.token "") -}}
    {{- fail "otelCollector.standaloneAuth.token and oidcIssuerUrl are mutually exclusive" -}}
  {{- end -}}
{{- end -}}
{{- if not (has .Values.metadata.txDurability (list "majority" "none")) -}}
{{- fail "metadata.txDurability must be either \"majority\" or \"none\"" -}}
{{- end -}}
{{- end }}
