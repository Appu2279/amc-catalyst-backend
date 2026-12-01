// =============================================
// models/simulatorPage.model.js
// =============================================
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

/**
 * The simulator page itself (the website build's public/index.html, about
 * 4 MB with its illustrations and academy sections). Kept in the database,
 * not the frontend's public folder, so only students with the section can
 * download it. Each import adds a row; the newest one is served, and older
 * rows stay as an instant rollback (delete the newest to go back).
 */
const SimulatorPage = sequelize.define(
  'SimulatorPage',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    html: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    station_count: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
  },
  {
    tableName: 'simulator_pages',
    underscored: true,
  }
);

export default SimulatorPage;
