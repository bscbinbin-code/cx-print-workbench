import { storedZip } from './stored-zip.mjs';

const MODEL = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
  '<resources><object id="1" type="model"><mesh><vertices>',
  '<vertex x="0" y="0" z="0"/><vertex x="8" y="0" z="0"/>',
  '<vertex x="0" y="8" z="0"/><vertex x="0" y="0" z="8"/>',
  '</vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/>',
  '<triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3"/>',
  '</triangles></mesh></object></resources><build><item objectid="1"/></build></model>',
].join('');

export function project3mf({ settings, plates = [1], sliceIndexes = [], predictions = null, thumbnail = null,
  filaments = {}, gcodePlates = Object.keys(predictions ?? {}) }) {
  const plateXml = plates.map((plate) => '<plate><metadata key="plater_id" value="' + plate + '"/></plate>').join('');
  const entries = [
    ['[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="json" ContentType="application/json"/><Default Extension="config" ContentType="application/json"/></Types>'],
    ['_rels/.rels',
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rel0" Target="/3D/3dmodel.model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'],
    ['3D/3dmodel.model', MODEL],
  ];
  if (settings != null) entries.push(['Metadata/project_settings.config', JSON.stringify(settings)]);
  entries.push(['Metadata/model_settings.config',
    '<?xml version="1.0" encoding="UTF-8"?><config>' + plateXml + '</config>']);
  for (const plate of plates) entries.push(['Metadata/plate_' + plate + '.json', '{}']);
  if (thumbnail) {
    for (const plate of plates) entries.push(['Metadata/plate_' + plate + '.png', thumbnail]);
  }
  for (const plate of gcodePlates) entries.push(['Metadata/plate_' + plate + '.gcode', '; test fixture']);
  if (predictions && Object.keys(predictions).length) {
    const sliceXml = Object.entries(predictions).map(([plate, seconds]) =>
      '<plate><metadata key="index" value="' + plate + '"/><metadata key="prediction" value="' + seconds + '"/>' + (filaments[plate] ?? '') + '</plate>').join('');
    entries.push(['Metadata/slice_info.config',
      '<?xml version="1.0" encoding="UTF-8"?><config>' + sliceXml + '</config>']);
  } else if (sliceIndexes.length) {
    const sliceXml = sliceIndexes.map((plate) => '<plate><metadata key="index" value="' + plate + '"/></plate>').join('');
    entries.push(['Metadata/slice_info.config',
      '<?xml version="1.0" encoding="UTF-8"?><config>' + sliceXml + '</config>']);
  }
  return storedZip(entries);
}

export const sampleSettings = {
  printer_model: 'Bambu Lab P1S',
  printer_variant: '0.6',
  nozzle_diameter: ['0.6'],
  print_settings_id: '0.28mm Draft @BBL P1S',
  filament_settings_id: ['Bambu PLA Basic @BBL P1S'],
  printer_settings_id: 'Bambu Lab P1S 0.6 nozzle',
  layer_height: '0.28',
  sparse_infill_density: '12%',
  wall_loops: '2',
  enable_support: '1',
};
