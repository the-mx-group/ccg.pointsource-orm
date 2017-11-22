var _ = require('lodash'),
    extend = require('util')._extend,
    JSONPath = require('jsonpath-plus'),
    FIELD_TYPES = require('./ormConstants').FIELD_TYPES,
    VALUE_CONVERTERS = require('./valueConverters'),
    RELATIONSHIPS = require('./ormConstants').RELATIONSHIPS,
    generator = require('./generator'),
    uuid = require('node-uuid'),
    async = require('async'),
    shortid = require('shortid'),
    Q = require('q'),
    objectDiff = require('deep-diff'),
    util = require('util'),
    logger = require('winston'),
    changeComputer = require('./changeComputer'),
    ValuesBuilder = require('./valuesBuilder'),
    JsonBuilder = require('./jsonBuilder'),
    MultipartUpdater = require('./multipartUpdater'),
    DependencyUpdater = require('./dependencyUpdater');


function PathVisitor(path){
    var currentPath = [];
    var foundAttribute = null;
    this.begin = function(a){
        if (!_.isNil(a.fieldPath)) {
            currentPath.push(a.fieldPath);
        }
    }

    this.visit = function(a){
        if (currentPath.join('.') === path)
        {
            foundAttribute = a;
            return false;
        }
    };

    this.end = function(a){
        if (!_.isNil(a.fieldPath)) {
            currentPath.pop(a.fieldPath);
        }
    }

    this.getAttribute = function(){
        return foundAttribute;
    }
}


/**
 * TODO: Future enhancement would be to create a composite instance where there is no table name for it, but the normal crud functions
 * can be invoked on it.  What it would actually be doing is delegating to its individual parts.
 *
 */


var Instance = function () {
    this.values = [];
    this._cachedDocument = null;
    this._adapterTarget = null;
    var self = this;
    /**
     * Creates a reference record
     * @param field
     * @param options
     * @param next
     */
    this.createRecord = function (field, options, next) {
        var modelName = null;
        var fieldValue = field.value;
        if (Array.isArray(fieldValue) === false) {
            fieldValue = [fieldValue];
        }
        var target = field.relationship.target;
        var createdRecords = [];
        async.each(fieldValue, function (value, cb) {
            if (typeof target === 'object') {
                // Polymorphism
                // Use the field value as the discriminator
                if (typeof target.oneOf === 'object') {
                    var discriminator = target.discriminator || field.fieldPath;
                    modelName = target.oneOf[value[discriminator]];
                }
            } else if (typeof target === 'function') {
                modelName = target(value);
            } else {
                modelName = target;
            }
            if (!modelName) {
                return cb('Model name cannot be null for field: ' + field.fieldPath);
            }
            var targetModel = self.Model.getModel(modelName);
            if (!targetModel) {
                return cb('Could not find target model: ' + modelName);
            }
            targetModel.create(value, options, function (err, record) {
                if (err) {
                    return cb(err);
                }
                createdRecords.push(record);
                cb(null, record);
            });
        }, function (err) {
            next(err, createdRecords);
        });
    }

    /**
     * Checks the schema to see if this record is allowed to be deleted
     */
    this.allowDelete = function(){
        var pkg = self.Model.getPackage();
        return pkg.allowDelete;
    }
};

Instance.prototype.set = function (values, options, next) {
    this._cachedDocument = null;
    if (next === undefined) {
        next = options;
        options = null;
    }
    options = options || {};
    var self = this;
    try {
        ValuesBuilder.buildValues(values, options, this.Model, function (err, builtValues) {
            if (err) {
                return next(err);
            }
            self.values = builtValues || [];
            var multipart = self.Model.getPackage().multipart;

            // If the model has an adapter target, then we need to create the target and not the parts
            var adaptModelName = self.Model.getPackage().adapt;
            if (multipart && !adaptModelName)
            {
                self.parts = [];
                return async.forEachOf(multipart, function(part, index, callback){
                    var partModel = self.Model.getModel(part.model);
                    if (!partModel){
                        return callback('Part model not found: ', part.model);
                    }
                    partModel.build(values, options, function(err, i){
                        if (err){
                            return callback(err);
                        }
                        self.parts.push(i);
                        callback();
                    });
                }, next);
            }
            if (adaptModelName)
            {

                var targetModel = self.Model.getModel(adaptModelName);
                if (!targetModel)
                {
                    return next('Target model not found...', adaptModelName);
                }
                return targetModel.build(values, options, function(err, i){
                    if (err){
                        return next(er);
                    }
                    self._adapterTarget = i;
                    next();
                });
            }
            next();


        });
    } catch (e) {
        console.log(e);
    }
};

/**
 * This should be deprecated.  This will not traverse the entire tree looking for a value
 * @param key
 * @param next
 * @returns {*|null}
 * @deprecated
 * @see getValueByPath
 */
Instance.prototype.getValue = function (key, next) {
    var attribute = this.values.find(function (item) {
        return item.fieldPath === key;
    });
    return attribute && attribute.value || null;
};

Instance.prototype.getValueByPath = function (key, next) {
    this.findValueByPath(key, function(err, attribute){
        if (err){
            return next(err);
        }
        next(null, attribute && attribute.value || null);
    });
};

Instance.prototype.setValue = function (key, value) {
    if (value !== null &&
        value !== undefined &&
        (!Array.isArray(value) || value.length > 0)) {
        var attribute = this.Model.getAttribute(key);
        if (attribute) {
            var cloned = _.extend({}, attribute);
            cloned.value = value;
            this._cachedDocument = null;
            this.values.push(cloned);
        }
    }
};


/**
 * Builds a json object from the set values
 */
Instance.prototype.toJson = function (options, next) {
    if (next === undefined){
        next = options;
        options = null;
    }
    options = options || {};

    if (this._cachedDocument)
    {
        return next(null, this._cachedDocument);
    }

    var self = this;
    var jsonBuilder = new JsonBuilder();
    jsonBuilder.build(this.values, function (err, doc) {
        if (err){
            return next(err);
        }
        async.forEachOf(self.parts || [], function(part, index, callback){
            part.toJson(function(err, subDoc){
                if (err){
                    return callback(err);
                }
                doc = _.merge(subDoc, doc);
                self._cachedDocument = doc;
                callback();
            });
        }, function(err){
            next(err, doc);
        });
    });

};

/**
 * Binds source values to target values.  If a relationship is specified, the
 * foriegn key attribute is inspected to determine which way the values are injected
 * @param source
 * @param target
 * @param field
 */

Instance.prototype.bindForeignKeyValues = function (field) {

    var foreignKey = field.relationship.foreignKey;
    if (Array.isArray(foreignKey) === false) {
        foreignKey = [foreignKey];
    }
    var self = this;
    _.forEach(foreignKey, function (fk) {
        var sourceKey = null;
        var targetKey = null;
        if (typeof foreignKey === 'object') {
            // Designated source/target
            sourceKey = fk.source;
            targetKey = fk.target;
        }
        var sourceValue = self.getValue(sourceKey);
        var fieldValue = field.value;
        if (Array.isArray(fieldValue) === false) {
            fieldValue = [fieldValue];
        }
        fieldValue.forEach(function (item) {
            item[targetKey] = sourceValue;
        });
    });
};

Instance.prototype.create = function (options, next) {
    this._create(options, next);
};


Instance.prototype._resolveLockRecordRequests = function(alsoLock, done){
    if (!alsoLock){
        return done();
    }

    var self = this;
    var lockObjects = [];
    async.each(alsoLock, function(lock, done){
        // Convert each lock def into something that can be run by a query
        var modelName = lock.model;
        var bindings = lock.bindings;
        var lockModel = self.Model.getModel(modelName);
        if (!lockModel)
        {
            return done('Model not found for lock: ' + modelName);
        }
        var lockObject = {
            table : lockModel.getTableName(),
            columns : {}
        }

        async.forEachOfSeries(bindings, function(binding, index, cb){
            var source = binding.source;
            var target = binding.target;
            lockModel.getAttributeByPath(target, function(err, targetAttribute){
                if (err){
                    return cb(err);
                }
                var column = targetAttribute.column;
                if (!column)
                {
                    return cb(util.format('Column for field: %s, for model: %s is not defined.  The record transaction cannot proceed', modelName, target));
                }
                self.getValueByPath(source, function(err, value){
                    if (err){
                        return cb(err);
                    }
                    if (_.isNil(value))
                    {
                        return cb(util.format('The field: %s, for model: %s had a null value for its lock binding.  The record transaction cannot proceed', self.getModelName(), source));
                    }
                    lockObject.columns[column] = value;
                    cb();
                });
            })
        }, function(err){
            if (err){
                return done(err);
            }
            lockObjects.push(lockObject);
            done();
        });

    }, function(err){
        done(err, lockObjects);
    });
}

Instance.prototype._execute = function(options, runnable, done){
    var self = this;
    async.series([function(cb){
        self._validateForCRUDOperation(cb);
    }, function(cb){
        self._resolveLockRecordRequests(options.alsoLock, function(err, locks){
            if (err){
                return cb(err);
            }
            options.alsoLock = locks;
            cb();
        })
    }], function(err){
        if (err){
            return done(err);
        }
        runnable(done);
    });
}

Instance.prototype._create = function (options, done) {
    var self = this;
    var tasks = [];


    this._execute(options, function(next){

        var belongToRefs = [];
        var hasRefs = [];

        // Filter out the references...
        var refs = self.values.filter(function (value) {
            return value.relationship;
        });

        // Filter out non references, and create a column mapping
        var vals = self.values.filter(function (value) {
            return !value.relationship;
        });

        tasks.push(function (callback) {
            convertValuesToInsertColumnMap(vals, callback);
        });
        tasks.push(function (callback) {
            async.waterfall([
                function (callback) {
                    self._expandValues(vals, callback);
                },
                function (vals, callback) {
                    convertValuesToColumnMap(vals, callback);
                }
            ], callback);
        });
        async.series(tasks, function (err, results) {
            if (err){
                return next(err);
            }
            var record = _.extend(results[0], results[1]);
            _.forEach(refs, function (field) {
                var relType = field.relationship.type;
                if (relType === RELATIONSHIPS.BELONGS_TO) {
                    if (typeof value === 'object') {
                        // This needs to be created first, then get the
                        belongToRefs.push(field);
                    } else {
                        var value = field.value;
                        var column = field.column;
                        // If the value is not an object then it is assumed
                        // that the value has been injected
                        if (column && !_.isNil(value)) {
                            record[column] = value;
                        }
                    }

                } else {
                    hasRefs.push(field);
                }
            });
            async.eachSeries(belongToRefs, function (field, cb) {
                self.createRecord(field, options, function (err, foreignRecords) {
                    if (err) {
                        return cb(err);
                    }
                    // Inject the foreign key here..
                    // Take the foreign key from the target, and insert it into the source
                    if (foreignRecords.length === 1) {
                        var foreignKey = field.relationship.foreignKey;
                        var keyValue = foreignRecords[0].getValue(foreignKey);
                        record[field.column] = keyValue;
                    } else {
                        return cb('There was an unexpected number of foreign records created.  BELONGS_TO_MANY not supported');
                    }
                    cb();

                });
            }, function (err, result) {
                if (err) {
                    return next(err);
                }

                options.connection.insert(self.Model.getTableName(), [record], options, function (err, results) {
                    if (err) {
                        return next(err);
                    }
                    // Insert the record
                    async.eachSeries(hasRefs, function (field, cb) {
                        // Inject foreign key values into the foreign records
                        self.bindForeignKeyValues(field);
                        self.createRecord(field, options, cb);
                    }, function (err, results) {
                        if (err){
                            return next(err);
                        }
                        async.parallel([function(callback){
                            DependencyUpdater.updateDependencies(self, options, callback);
                        }, function(callback){
                            MultipartUpdater.upsertMultipartDoc(self, options, callback);
                        }], next);

                    });
                });

            });
        });
    }, done);
}

Instance.prototype._validateForCRUDOperation = function(next){
    var self = this;
    this.Model.getPrimaryKeyFields(function(err, fields){
        if (err){
            return next(err);
        }
        async.forEachOfSeries(fields, function(field, index, cb){
            self.findValueByPath(field, function(err, value){
                if (err){
                    return cb(err);
                }
                cb(_.isNil(value) || _.isNil(value.value) ? util.format('Primary key: %s does not exist in instance type: %s' , field, self.Model.getModelName()) : null);
            });
        }, next);
    });
}

Instance.prototype._upsert = function (options, next) {
    var self = this;
    // Do a query to see if this record needs to be updated or inserted
    self.find(options, function (err, primaryKeyQuery, record) {
        if (err) {
            return next(err);
        }
        if (record && primaryKeyQuery) {
            return self._update(options, primaryKeyQuery, record, next);
        }
        self._create(options, next);
    });
}

Instance.prototype.upsert = function (options, next) {
    this._upsert(options, next);
};

function convertValuesToColumnMap(values, includeFN, next) {
    if (next === undefined) {
        next = includeFN;
        includeFN = null;
    }
    var record = {};
    async.forEachOfSeries(values, function (v, index, callback) {
        Q.when(v.accept({
            visit: function (attribute) {
                var include = !attribute.ignoreOnDoc && !attribute.ignore;
                if (include && _.isFunction(includeFN)) {
                    include = includeFN(attribute);
                }
                if (include) {

                    var value = attribute.value;
                    var column = attribute.targetColumn || attribute.column;
                    if (column) {
                        record[column] = value;
                    }
                }
            }
        }), callback, callback);
    }, function (err) {
        next(err, record);
    })


}

function convertValuesToInsertColumnMap(values, next) {
    convertValuesToColumnMap(values, function (field) {
        return !_.isNil(field.value);
    }, next);
}

/**
 * This is a simple pull all the data out of the values to form a flat column mapping.
 * Ignores primary ke attributes as this is for an update.  The primary key attributes
 * are used in the where clause
 * @param values
 * @returns {{}}
 */
function convertValuesToUpdateColumnMap(values, next) {
    convertValuesToColumnMap(values, function (field) {
        return !field.primaryKey;
    }, next)
}

Instance.prototype.getPrimaryKeyQuery = function(next){
    var self = this;
    this.Model.getPrimaryKeyFields(function(err, keys){
        if (err){
            return next(err);
        }
        if (!keys || keys.length === 0) {
            return next('No primary key defined');
        }

        var primKeyQuery = {};
        async.forEachOfSeries(keys, function(key, index, cb){
            self.findValueByPath(key, function(err, value){
                if (err){
                    return cb(err);
                }
                if (value && value.value) {
                    primKeyQuery[key] = value.value;
                }
                cb();
            });

        }, function(err){
            next(err, primKeyQuery);
        });
    });
}

Instance.prototype.find = function (options, next) {
    if (next === undefined)
    {
        next  = options;
        options = null;
    }
    options = options || {};
    var self = this;
    this.getPrimaryKeyQuery(function(err, keyQuery){
        if (err){
            return next(err);
        }
        if (!keyQuery) {
            return next('Cannot update without primary key');
        }
        self.Model.findOne(keyQuery, options, function (err, records) {
            if (err) {
                return next(err);
            }
            if (records.length === 1) {
                return next(null, keyQuery, records[0]);
            }
            next();
        });
    })



    //var self = this;
    //var primKeyQuery = {};
    //_.forEach(key, function (k) {
    //    var value = self.getValue(k.fieldPath);
    //    if (value) {
    //        primKeyQuery[k.fieldPath] = value;
    //    }
    //});
    //if (Object.keys(primKeyQuery).length === 0) {
    //    return next('Primary key not defined for model: ' + this.Model.getModelName());
    //}

}

Instance.prototype.adapt = function (modelName, next) {
    // This is sort of a useless check, but check to see if the _adapterTarget model is the same as the passed in model name
    if (this._adapterTarget && this._adapterTarget.Model.getModelName() === modelName)
    {
        return next(null, this._adapterTarget);
    }
    next('Could not adapt to model: ', modelName);

}

/**
 * Goes through the values that are to be updated, and expends on any foreign
 * injectable references.
 *
 * NOTE: This only works with one dimensional objects.  If multi-dimensional is required,
 * some work needs to be done
 *
 * @param vals
 * @param next
 * @returns {*}
 * @private
 */

Instance.prototype._expandValues = function (vals, next) {

    var nullInstanceValues = function(model, callback){
        model.build({}, function(err, nullInstance){
            callback(null, nullInstance.values);
        });
    }

    var self = this;
    var tasks = [];
    _.forEach(vals, function (v) {
        var expandDesc = v.expand;
        if (expandDesc) {
            tasks.push(function (callback) {
                async.waterfall([
                    function(cb){
                        var expandModelName = expandDesc.model;
                        if (!expandModelName) {
                            cb();
                        }
                        var query = {};
                        _.forEach(expandDesc.keys, function (target, source) {
                            var val = self.getValue(source);
                            if (val) {
                                query[target] = val;
                            }
                        });
                        var expandModel = self.Model.getModel(expandModelName);
                        if (!expandModel) {
                            return cb('Could not find injectable model: ', expandModelName);
                        }

                        if (_.keys(query).length === 0)
                        {
                            return nullInstanceValues(expandModel, cb);
                        }

                        expandModel.findOne(query, {returnAsModel: true}, function (err, results) {
                            if (err) {
                                return cb(err);
                            }

                            if (results.length === 1) {
                                return cb(null, results[0].values);
                            }
                            else if (results.length === 0) {
                                // We need to set all of the values for this record to null
                                return nullInstanceValues(expandModel, cb);
                            } else {
                                cb('To many records found for keys: ', query);
                            }
                        });
                    },
                    function(vals, cb){
                        // Always merge in even if we don't have source values to merge
                        var merge = expandDesc.merge;
                        if (!merge)
                        {
                            return cb(null, vals);
                        }

                        self.findValueByPath(merge, function(err, chunk){
                            if (err){
                                return cb(err);
                            }
                            if (chunk) {
                                _.forEach(chunk.properties, function (p) {
                                    var found = _.find(vals, function (value) {
                                        return value.fieldPath === p.fieldPath;
                                    });
                                    if (found) {
                                        found.value = p.value;
                                    } else {
                                        vals.push(p);
                                    }
                                });
                            }
                            cb(null, vals);
                        })

                    }
                ], callback)

            });
        }
    });
    async.parallel(tasks, function (err, results) {
        if (err) {
            return next(err);
        }
        var allResults = [];
        _.forEach(results, function (r) {
            allResults = allResults.concat(r);
        });
        next(null, allResults);
    });
}

Instance.prototype.accept = function (visitor, level , startAttribute, next) {
    if (next === undefined)
    {
        next = startAttribute;
        startAttribute = null;
    }

    startAttribute = startAttribute || this.values;

    if (!_.isArray(startAttribute))
    {
        startAttribute = [startAttribute];
    }
    async.forEachOfSeries(startAttribute, function (a, index, callback) {
        Q.when(a.accept(visitor, level), function (keepGoing) {
            callback(_.isNil(keepGoing) || keepGoing ? null : 'Stop');
        }, function (err) {
            callback(err);
        });
    }, function(err){
        next(err !== 'Stop' ? err : null);
    });
};

Instance.prototype.getDocumentIdValue = function(next){
    var self = this;
    this.Model.getAttributeByPath('_id', function(err, a){
        if (err){
            return next(err);
        }
        var fieldPaths = [];
        var columns = _.isArray(a.column) ? a.column : [a.column];
        _.forEach(columns, function(item){
            var fieldPath = self.Model.getKeyForColumn(item);
            if (fieldPath)
            {
                fieldPaths.push(fieldPath);
            }else{
                throw new Error(util.format('Cannot find a field path for column: %s', item));
            }
        });
        var values = [];
        async.forEachOfSeries(fieldPaths, function(fieldPath, index, cb){
            self.findValueByPath(fieldPath, function(err, att){
                if (err){
                    return cb(err);
                }
                values.push(att.value);
                cb();
            })
        }, function(err){
            next(err, values.join('_'));
        });

    });
};

Instance.prototype.findValueByPath = function (path, next) {
    if (!_.isArray(path))
    {
        path = [path];
    }
    var v = new PathVisitor(path.join('.'));
    var self = this;
    this.accept(v, -1, function(err){
        if (err){
            return next(err);
        }
        var a = v.getAttribute();
        next(null, a);
    });
}

Instance.prototype._update = function (options, primaryKeyQuery, oldRecord, done) {

    // Do a primary key search to see if the record exists.
    // If not, do a create instead.
    var self = this;
    if (!oldRecord || !primaryKeyQuery)
    {
        return next('Old record not found, or the primary key query does not exist.  Cannot update.');
    }

    this._execute(options, function(next){
        // Need to convert the query that has key/value according to the document model
        // into one that is native and uses the column names but same values.
        self.Model._generateQueryFromKeys(primaryKeyQuery, options, function(err, nativeQuery){
            if (err){
                return next(err);
            }
            //Construct a diff object between the incoming changes and the current record
            //This is a waste.  I am rebuilding the old json as an incoming document so that any
            //triggers and value handlers that transform the data are accounted for when computing the
            //diff. If the data wasn't so crappy, this wouldn't be necessary.
            self.Model.getModel(self.Model.getModelName()).build(oldRecord, function (err, oldInstance) {
                if (err) {
                    return next(err);
                }
                changeComputer.computeChange(oldInstance, self, function (err, diff) {
                    if (err) {
                        return next(err);
                    }
                    if (diff.length === 0) {
                        logger.debug('No differences found between the source record and the target record, ignoring update.. ');
                        return next();
                    }
                    var tasks = [];
                    tasks.push(function(cb){
                        convertValuesToUpdateColumnMap(diff, cb);
                    });
                    tasks.push(function(cb){
                        async.waterfall([
                            function (callback) {
                                self._expandValues(diff, callback);
                            },
                            function (vals, callback) {
                                convertValuesToColumnMap(vals, callback);
                            }
                        ], cb);
                    });
                    async.series(tasks, function(err, results){
                        if (err){
                            return next(err);
                        }
                        var columnMap = _.extend(results[1], results[0]);
                        if (_.isEmpty(columnMap))
                        {
                            return next();
                        }
                        return options.connection.update(self.Model.getTableName(),
                            nativeQuery.where,
                            columnMap,
                            options,
                            function(err, results){
                                if (err){
                                    return next(err);
                                }

                                async.parallel([function(callback){
                                    DependencyUpdater.updateDependencies(self, options, callback);
                                }, function(callback){
                                    MultipartUpdater.upsertMultipartDoc(self, options, callback);
                                }], function(err){
                                    next(err,true);
                                });


                            });
                    });
                });
            });
        });
    }, done);
};




Instance.prototype.delete = function(options, next){
    if (!this.allowDelete())
    {
        return next();
    }
    var self = this;
    this._execute(options, function(done){
        // In order to properly delete something, the primary keys must be set.
        // This guards against a deleteAll situation
        async.waterfall([function(callback){
            self.getPrimaryKeyQuery(function(err, query){
                if (err){
                    return callback(err);
                }
                self.Model._generateQueryFromKeys(query, options, callback);
            })
        }, function(query, callback){
            options.connection.delete(self.Model.getTableName(), query, callback);
        }], done);
    }, next);

    //var pkg = self.Model.getPackage();
    //var cascadeDelete = pkg.cascadeDelete;
    //if (cascadeDelete)
    //{
    //    // Go through each table, and generate the query for it based on it's parent
    //    _.forEach(cascadeDelete, function(item){
    //        var tableName = item.table;
    //        var clonedQuery = _.cloneDeep(keys);
    //        _.forEach(item.select, function(s){
    //            var modify = s.modify;
    //            if (modify && _.keys(modify).length === 1) {
    //                var field = s.field;
    //                var condition = clonedQuery[field];
    //                if (condition) {
    //                    // Right now, this is extremely simple.  There is no support for nested and/or
    //                    if (_.keys(condition).length !== 1) {
    //                        return next('Query substitute does not work with nested conditions');
    //                    }
    //                    _.forEach(_.keys(condition), function (key) {
    //
    //                        _.forEach(modify, function(modifyValue, operator){
    //                            if (operator === '$add')
    //                            {
    //                                condition[key] = (parseInt(condition[key]) + parseInt(modifyValue));
    //                            }else{
    //                                return next(util.format('Unknown operation: %s', operator));
    //                            }
    //                        });
    //                    });
    //                }
    //            }
    //        });
    //
    //        tasks.push(function(callback){
    //            self._generateQueryFromKeys(clonedQuery, options, tableName, function(err, query){
    //                if (err){
    //                    return callback(err);
    //                }
    //                options.connection.delete(tableName, query, callback);
    //            });
    //        });
    //    });
    //}
    //async.series(tasks, next);
}

module.exports = Instance;