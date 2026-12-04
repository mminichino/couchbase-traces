import { CbtTask, PingTaskArgs } from '@/tasks/types';
import logger from '@/utils/logger';

export default class PingPongTask implements CbtTask {
  constructor(private args: PingTaskArgs) {}

  async execute(): Promise<void> {
    logger.info(`
                   O .
                 _/|\\_-O
                ___|_______
               /     |     \
              /      |      \
             #################
            /   _ ( )|        \
           /    ( ) ||         \
          /  \\  |_/ |          \
         /____\\/|___|___________\
            |    |             |
            |   / \\           |
            |  /   \\          |
            |_/    /_
        `);
  }

  name(): string {
    return this.args.taskName;
  }

  async asyncDispose(): Promise<void> {}
}
