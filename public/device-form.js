'use strict';

const fields = document.querySelector('[data-device-form]').elements;
function toggleName(input, show) {
  input.parentElement.hidden = !show;
  input.disabled = !show;
  input.required = show;
}

function updateClassification() {
  const category = fields.categoryId.value;
  const type = fields.typeId;
  let hasTypes = false;
  for (const group of type.querySelectorAll('optgroup')) {
    const matches = group.dataset.category === category;
    group.hidden = group.disabled = !matches;
    if (matches) hasTypes = true;
  }
  type.disabled = !category;
  if (!category || type.selectedOptions[0]?.closest('optgroup')?.disabled) type.value = '';
  if (category && !hasTypes) type.value = 'new';
  toggleName(fields.categoryName, category === 'new');
  toggleName(fields.typeName, type.value === 'new');
}

fields.categoryId.addEventListener('change', () => {
  fields.typeId.value = '';
  updateClassification();
});
fields.typeId.addEventListener('change', updateClassification);
window.addEventListener('pageshow', updateClassification);
updateClassification();
