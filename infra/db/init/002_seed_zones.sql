-- Zonas críticas de demostración (Bogotá). El simulador y la app móvil generan rutas que las cruzan.
INSERT INTO critical_zones (zone_id, name, lat, lng, radius_m) VALUES
  ('ZC-CENTRO',  'Zona de carga restringida Centro', 4.5981, -74.0758, 600),
  ('ZC-PUERTO',  'Puerto seco Fontibón',             4.6782, -74.1469, 800),
  ('ZC-SUR',     'Corredor de riesgo Autopista Sur', 4.5806, -74.1536, 700),
  ('ZC-NORTE',   'Centro de distribución Norte',     4.7559, -74.0466, 500),
  ('ZC-AERO',    'Perímetro Aeropuerto El Dorado',   4.7016, -74.1469, 900)
ON CONFLICT (zone_id) DO NOTHING;
