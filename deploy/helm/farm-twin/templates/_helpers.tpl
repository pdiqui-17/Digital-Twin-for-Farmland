{{- define "farm-twin.labels" -}}
app.kubernetes.io/part-of: digital-twin-farm
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}

{{/* Image cho một thành phần: dict "root" $ "name" "<tên>" => <registry>/dtf-<tên>:<tag> */}}
{{- define "farm-twin.image" -}}
{{- $img := .root.Values.image -}}
{{- if $img.registry -}}
{{ printf "%s/dtf-%s:%s" (trimSuffix "/" $img.registry) .name $img.tag }}
{{- else -}}
{{ printf "dtf-%s:%s" .name $img.tag }}
{{- end -}}
{{- end -}}

{{- define "farm-twin.configName" -}}
{{ .Release.Name }}-config
{{- end -}}
