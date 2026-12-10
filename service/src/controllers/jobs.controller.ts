import { Request, Response } from 'express';
import { getDabusJobs } from '../services/dabusJobs.service';
import { logger } from '../utils/logger.utils';

export async function get(
  _request: Request,
  response: Response
): Promise<void> {
  logger.info('Fetching stateless Dabus job status');
  try {
    response.status(200).json(await getDabusJobs());
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Failed to fetch Dabus jobs';
    const details =
      error instanceof Error ? error.stack || message : String(error);
    logger.error(`Failed to fetch Dabus jobs: ${details}`);
    // Connect captures stderr separately from the application logger.
    // eslint-disable-next-line no-console
    console.error('Failed to fetch Dabus jobs:', error);
    response
      .status(500)
      .json({ message: message || 'Failed to fetch Dabus jobs' });
  }
}
