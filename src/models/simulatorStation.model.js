// =============================================
// models/simulatorStation.model.js
// =============================================
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

/**
 * One clinical simulator station, loaded by `npm run simulator:import` from
 * the simulator build (website_voice_simulator/data/stations.json).
 *
 * `data` is the full station, hidden parts included (patient and examiner
 * prompts, rubric, model consultation). It never leaves the server whole:
 * students get the reading screen inside the page, and the marking material
 * only through /api/simulator/review after they open a station.
 *
 * `bank` is the stored answer bank the patient and examiner reply from
 * without calling the AI: { patient: [{ q: [phrasings], a }], examiner: [...] }.
 * Import seeds it from the station's own scripted answers; the optional
 * `npm run simulator:build-bank` adds AI-written phrasings once, and import
 * keeps those on later re-imports.
 */
const SimulatorStation = sequelize.define(
  'SimulatorStation',
  {
    id: {
      type: DataTypes.STRING(40),
      primaryKey: true,
    },
    title: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    data: {
      type: DataTypes.JSONB,
      allowNull: false,
    },
    bank: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
  },
  {
    tableName: 'simulator_stations',
    underscored: true,
  }
);

export default SimulatorStation;
