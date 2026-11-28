type NamedTag = { id: string; name: string };

export function editableRule(template: string, tags: NamedTag[]) {
  if (!template) return "";
  let value = template.endsWith(".{extension}") ? template.slice(0, -".{extension}".length) : template.replaceAll("{extension}", "");
  if (value.endsWith("extension")) value = value.slice(0, -"extension".length);
  if (value.endsWith(".")) value = value.slice(0, -1);
  tags.forEach((tag) => { value = value.replaceAll(`{tag:${tag.id}}`, `{${tag.name}}`); });
  return value;
}

export function storedRule(ruleText: string, tags: NamedTag[]) {
  let value = ruleText.trim();
  tags.forEach((tag) => { value = value.replaceAll(`{${tag.name}}`, `{tag:${tag.id}}`); });
  return value ? `${value}.{extension}` : "";
}
